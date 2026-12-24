# Recall - AI flashcards from web highlights

Highlight text on a webpage, generate flashcards, and study them later. Recall streams the AI response, validates the JSON, and retries once with the error message if validation fails.

## What you need

- Chrome or Edge.
- Python 3.11 or newer installed on your computer.
- Your own Gemini API key with access to the selected model. Get one from [Google AI Studio](https://aistudio.google.com/apikey). Provider charges may apply.

**The Gemini API-key setup below does not require gcloud.** Claude and other supported providers are explained further down.

## 1. Open the project folder

Download and extract the repository or the **complete source ZIP**. Open the `session2` folder, or `Recall-session2` if you extracted the source ZIP.

This folder should contain `start.ps1`, `.env.example`, and the `extension` folder.

On Windows, open this folder in File Explorer, type `powershell` in the address bar, and press Enter. Run the following commands in that terminal.

## 2. Add your Gemini API key

For first-time setup, run:

```powershell
Copy-Item .env.example .env
notepad .env
```

If `.env` already exists, open it instead of copying over it.

In Notepad, fill in this line with your own key, then save and close the file:

```dotenv
GEMINI_API_KEY=your_key_here
```

Keep `.env` private. Do not upload it to GitHub or enter the key in the extension.

## 3. Start the local helper

```powershell
powershell -ExecutionPolicy Bypass -File .\start.ps1
```

The first run installs the Python requirements. Wait until you see that the server is running at `http://127.0.0.1:8765`.

**Keep this terminal open while using AI generation.** For future use, run this same command; you do not need to repeat the key setup. Saved cards and manual study work without the helper.

## 4. Load the extension

1. In Chrome, open `chrome://extensions`. In Edge, open `edge://extensions`.
2. Turn on **Developer mode**.
3. Click **Load unpacked**.
4. Select the project's **extension** folder containing `manifest.json`.
5. Pin Recall using the browser's Extensions menu.

If Recall is already installed from this folder, click **Reload** instead. The current version is **2.1.0**. There is no Connection tab or pairing token.

## 5. Make and study flashcards

1. Open a regular webpage and highlight a passage, then click Recall. You can also paste text directly.
2. Select a model and the number of cards, then click **Generate flashcards**.
3. Watch the response stream. Once validation passes, check the answers and source quotations.
4. Click **Save to my library**.
5. Open **Study**, reveal an answer, and choose **Again** or **Got it**.

Keep the popup open during generation, or use the expand button **before generating** to work in a tab. Your cards are stored locally; only your selected passage and generation instructions are sent to the chosen provider.

## Use a different model or key

- For the default Gemini models, changing `GEMINI_API_KEY` in `.env` is enough.
- For another model/provider, copy `models.example.json` to `models.local.json`. Set your model ID, provider and endpoint as needed, keep the entries you want, and set `default_model` to one of their IDs. Put the corresponding key in `.env`.
- Restart the helper after changing a key. Reopen Recall after changing the model list; it loads the configured models automatically.

Supported options are **Gemini, Vertex/gcloud, Claude, and OpenAI-compatible streaming chat APIs**, including compatible local servers. A model must be accessible to your key and support the selected API format.

See [PROVIDERS.md](PROVIDERS.md) for copyable configuration examples. Existing gcloud users can leave the Gemini key empty and continue using `gcloud auth application-default login`.

## Results and reproduction

The original eight-task comparison for each Gemini model is in [evaluation/RESULTS.md](evaluation/RESULTS.md), with [raw results](evaluation/results.json).

To rerun the baseline, open a second terminal in this folder while the helper is running:

```powershell
.venv/Scripts/python.exe -m evaluation.run
```

This tests the first two configured models. New results go to `evaluation/runs/<timestamp>/`, preserving the original results. Missing usage or configured pricing is reported as N/A. Custom-model benchmark commands are in [PROVIDERS.md](PROVIDERS.md).

## Quick fixes

| Problem | What to do |
|---|---|
| Cannot reach the helper | Run `start.ps1` and keep its terminal open. |
| Missing or rejected API key | Check `.env`, key access and provider quota, then restart the helper. |
| Model unavailable | Configure an available model ID using [PROVIDERS.md](PROVIDERS.md). |
| Old model list or Connection tab | Restart the updated helper, reload Recall at the browser's extensions page, and close/reopen any Recall tabs. Confirm version 2.1.0 and the correct extension folder. |
| Port 8765 already in use | Stop the previous Recall helper with Ctrl+C before starting another copy. |
| Cannot capture text | Use a normal webpage, or paste the passage directly into Recall. |

For code details, see [HOW_IT_WORKS.md](HOW_IT_WORKS.md). For tests and the distinction between live-provider evidence and fixture tests, see [TESTING.md](TESTING.md).
