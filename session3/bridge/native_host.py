"""Chrome starts this program when the Toolnest agent needs it and stops it when the agent closes.

Native messaging: each message is a 4-byte length followed by JSON, on stdin and stdout.
Requests:  {rid, type: "models"} or {rid, type: "chat", model, system, messages, tools}
Responses: {rid, type: "models", ...} or the events described in llm.py, each with the request's rid.
"""
import json
import os
import struct
import threading

def take_pipes():
    """Keep Chrome's pipes private. Google's library runs gcloud, and a child process that inherits
    them would hang on our input or corrupt our output."""
    pipes = os.fdopen(os.dup(0), 'rb'), os.fdopen(os.dup(1), 'wb')  # os.dup copies are not inherited
    null = os.open(os.devnull, os.O_RDWR)
    os.dup2(null, 0)
    os.dup2(null, 1)
    os.close(null)
    return pipes

from pydantic import BaseModel, Field, ValidationError

from llm import ConfigurationError, Message, Tool, chat, get_model, public_config

MAX_REPLY = 1_000_000  # Chrome drops the connection above 1 MB per message
lock = threading.Lock()


class ChatRequest(BaseModel):
    model: str | None = None
    system: str
    messages: list[Message] = Field(min_length=1)
    tools: list[Tool] = Field(default_factory=list)


def handle(request):
    """Yield the replies to one request."""
    try:
        if request.get('type') == 'models':
            yield {'type': 'models', **public_config()}
        elif request.get('type') == 'chat':
            body = ChatRequest.model_validate(request)
            yield from chat(get_model(body.model), body.system, body.messages, body.tools)
        else:
            yield {'type': 'error', 'message': 'Unknown request. Rebuild and reload Toolnest.'}
    except ConfigurationError as exc:
        yield {'type': 'error', 'message': str(exc)}
    except ValidationError:
        yield {'type': 'error', 'message': 'The helper could not read this conversation. Start a new chat.'}


def encode(message):
    data = json.dumps(message).encode()
    return struct.pack('=I', len(data)) + data


def respond(request, out):
    for reply in handle(request):
        frame = encode({**reply, 'rid': request.get('rid')})
        too_big = len(frame) > MAX_REPLY
        if too_big:
            frame = encode({'type': 'error', 'message': 'The model sent too much data at once. Ask for a smaller result.', 'rid': request.get('rid')})
        with lock:
            out.write(frame)
            out.flush()
        if too_big:
            return


def read_exact(stream, size):
    data = b''
    while len(data) < size:
        part = stream.read(size - len(data))
        if not part:
            return None
        data += part
    return data


def main():
    chrome_in, chrome_out = take_pipes()
    while (header := read_exact(chrome_in, 4)) is not None:
        body = read_exact(chrome_in, struct.unpack('=I', header)[0])
        if body is None:
            break
        threading.Thread(target=respond, args=(json.loads(body), chrome_out), daemon=True).start()
    os._exit(0)  # Chrome closed the connection: stop at once, even mid-reply


if __name__ == '__main__':
    main()
