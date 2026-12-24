# Dictée

## Set up

1. To use Claude, paste your Anthropic API key on the **Configuration** tab and save. To use only an AI
   you've set up in Home Assistant, leave it empty.
2. On the **Info** tab, start the add-on and turn on **Show in sidebar**.
3. Open Home Assistant in a browser (Safari on an iPad) and choose **Dictée** in the sidebar.
4. On the writing screen, choose **Pen** or **Keyboard**. The app remembers your choice on each device.

Settings changes take effect after a restart of the add-on.

## Choosing the AI

If Home Assistant has an AI Task (Google Gemini, OpenAI, Ollama and others add one), you can
use it in Dictée. Open Dictée, tap **Settings**, and choose one AI to write the sentences and one to mark your answers. The choice
applies on all your devices.

Reading handwriting is the hard part: the AI must be able to see images, and some quietly correct your
mistakes. Check the marks closely after switching. If an AI can't say where the words are on the page,
the marks appear only on the sentence below your handwriting.

While a Home Assistant AI reads a page, its image is kept in the media folder (`dictee`), then deleted.

## Your history

Each marked session is one file in the `sessions` folder of this add-on's config folder. With the
Samba add-on, look in the `addon_configs` share for the folder ending in `_dictee`. To bring in
sessions from another computer, copy its `data/sessions` files there and restart the add-on.

Home Assistant backups that include this add-on contain your history and your API key.
