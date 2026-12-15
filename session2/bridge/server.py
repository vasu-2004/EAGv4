"""Loopback-only authenticated bridge. Never distributes cloud credentials."""
import json
import re
import secrets
from pathlib import Path

from fastapi import FastAPI, Header, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse, JSONResponse
from pydantic import BaseModel, Field
from typing import Literal
from bridge.engine import generate

LOCAL = Path(__file__).resolve().parents[1] / '.local'
LOCAL.mkdir(exist_ok=True)
TOKEN_FILE = LOCAL / 'bridge-token.txt'
if not TOKEN_FILE.exists():
    TOKEN_FILE.write_text(secrets.token_urlsafe(32))
TOKEN = TOKEN_FILE.read_text().strip()
app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
app.add_middleware(CORSMiddleware, allow_origin_regex=r'chrome-extension://[a-p]{32}',
                   allow_methods=['POST', 'GET'], allow_headers=['Authorization', 'Content-Type'])


@app.middleware('http')
async def boundary(request: Request, call_next):
    if request.headers.get('host') not in ('127.0.0.1:8765', 'localhost:8765', 'testserver'):
        return JSONResponse({'detail': 'Invalid host'}, status_code=403)
    origin = request.headers.get('origin')
    if origin and not re.fullmatch(r'chrome-extension://[a-p]{32}', origin):
        return JSONResponse({'detail': 'Extension origins only'}, status_code=403)
    if int(request.headers.get('content-length', '0')) > 32000:
        return JSONResponse({'detail': 'Request too large'}, status_code=413)
    return await call_next(request)


def authenticate(authorization):
    if not secrets.compare_digest(authorization or '', 'Bearer ' + TOKEN):
        raise HTTPException(401, 'Bridge token missing or incorrect. Copy it from .local/bridge-token.txt.')


class GenerateRequest(BaseModel):
    passage: str = Field(min_length=20, max_length=6000)
    count: int = Field(default=2, ge=1, le=3, strict=True)
    model: Literal['gemini-2.5-flash', 'gemini-2.5-flash-lite'] = 'gemini-2.5-flash'


@app.get('/health')
def health(authorization: str | None = Header(default=None)):
    authenticate(authorization)
    return {'status': 'ready'}


@app.post('/generate')
def stream(body: GenerateRequest, authorization: str | None = Header(default=None)):
    authenticate(authorization)
    if len(body.passage.strip()) < 20:
        raise HTTPException(422, 'Passage needs at least 20 non-padding characters')
    def events():
        for event in generate(body.passage, body.count, body.model):
            yield json.dumps(event, ensure_ascii=False) + '\n'
    return StreamingResponse(events(), media_type='application/x-ndjson', headers={'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no'})
