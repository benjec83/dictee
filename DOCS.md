# Dictée

## Set up

1. Set up an AI in Home Assistant that has an AI Task, such as Google Gemini, OpenAI, Anthropic or Ollama.
2. On the **Info** tab, start the add-on and turn on **Show in sidebar**.
3. Open Home Assistant in a browser (Safari on an iPad) and choose **Dictée** in the sidebar.
4. On the writing screen, choose **Pen** or **Keyboard**. The app remembers your choice on each device.

## Length and chunk size

On the first screen, choose how long the sentences are and how many words are read at a time. More words
at a time means more to remember before you write. A sentence that fits in one chunk is read whole.

## Choosing the AI

Open Dictée, tap **Settings**, and choose one AI to write the sentences and one to mark your answers. The
list shows every AI Task in Home Assistant. The choice applies on all your devices.

Reading handwriting is the hard part: the AI must be able to see images, and some quietly correct your
mistakes. Check the marks closely after switching. If an AI can't say where the words are on the page,
the marks appear only on the sentence below your handwriting.

While a Home Assistant AI reads a page, its image is kept in the media folder (`dictee`), then deleted.

## Your history

Each marked session is one file in the `sessions` folder of this add-on's config folder. With the
Samba add-on, look in the `addon_configs` share for the folder ending in `_dictee`. To bring in
sessions from another computer, copy its `data/sessions` files there and restart the add-on.

Home Assistant backups that include this add-on contain your history.
