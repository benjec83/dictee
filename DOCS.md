# Dictée

## Set up

1. On the **Configuration** tab, paste your Anthropic API key and save.
2. On the **Info** tab, start the add-on and turn on **Show in sidebar**.
3. Open Home Assistant in a browser (Safari on an iPad) and choose **Dictée** in the sidebar.
4. On the writing screen, choose **Pen** or **Keyboard**. The app remembers your choice on each device.

Settings changes take effect after a restart of the add-on.

## Your history

Each marked session is one file in the `sessions` folder of this add-on's config folder. With the
Samba add-on, look in the `addon_configs` share for the folder ending in `_dictee`. To bring in
sessions from another computer, copy its `data/sessions` files there and restart the add-on.

Home Assistant backups that include this add-on contain your history and your API key.
