# Raspberry Pi Kiosk — Setup & CLI Runbook

Wat er op de Pi's draait, hoe je de browser vanaf de CLI reset, en wat er
geregeld is zodat een Pi na een stroomonderbreking vanzelf terugkomt zonder
wifi- of andere dialogen.

## De Pi's

| Slot          | Hostname      | Tailscale IP     | SSH user  |
| ------------- | ------------- | ---------------- | --------- |
| `FLASH-PI-01` | `FLASH-PI-01` | `100.74.132.2`   | `flashpi` |
| `FLASH-PI-02` | `FLASH-PI-02` | `100.88.211.89`  | `flashpi` |
| `FLASH-PI-03` | `FLASH-PI-03` | `100.110.131.31` | `flashpi` |

Alles loopt over Tailscale. Staat Tailscale op je Mac uit, dan lijkt alles
"down" terwijl de Pi's gewoon draaien:

```bash
/Applications/Tailscale.app/Contents/MacOS/Tailscale status   # check
/Applications/Tailscale.app/Contents/MacOS/Tailscale up       # aanzetten
```

## Runtime-pad

De Pi opent Flash niet rechtstreeks, maar een lokale loader-pagina:

```
labwc autostart  ->  ~/FLASH/flash-kiosk/deploy/kiosk.sh
                      |
                      +- python3 -m http.server 8099 (serveert loader.html)
                      +- chromium --kiosk --app=http://127.0.0.1:8099/loader.html?url=<TARGET>
                                                                                      |
                              https://flash.cursorpointer.be/display/FLASH-PI-0X <----+
```

`kiosk.sh` leidt de URL af uit de **hostname**, dus dezelfde regel werkt op elke
Pi. De loader toont zwart i.p.v. een Chrome-foutpagina als de server even weg is,
en blijft pollen tot de feed terug is.

De `while true`-lus in `kiosk.sh` is de watchdog: valt Chromium om, dan start hij
2 seconden later opnieuw. **Daarom komt het venster terug na een kale
`pkill chromium`** — dat is de bedoeling, geen bug.

## `flash-kiosk` — browser resetten via CLI

Op elke Pi staat `/usr/local/bin/flash-kiosk`. Draai het op de Pi zelf, of
vanaf je Mac met `ssh flashpi@<ip> "flash-kiosk <cmd>"`.

| Commando               | Wat het doet                                                       | Wanneer                                 |
| ---------------------- | ------------------------------------------------------------------ | --------------------------------------- |
| `flash-kiosk status`   | kiosk/chromium/loader-PIDs, actieve URL, HTTP-code feed, netwerk    | eerste check, altijd                    |
| `flash-kiosk restart`  | kill Chromium, watchdog herstart hem binnen ~2s                     | pagina hangt of stream bevroren         |
| `flash-kiosk reload`   | stuurt F5 naar de kiosk (valt terug op `restart`)                   | lichte hik                              |
| `flash-kiosk hard`     | stopt `kiosk.sh` + Chromium + loader, start `kiosk.sh` opnieuw      | verkeerde URL, watchdog zelf vastgelopen |
| `flash-kiosk wipe`     | wist `~/.config/chromium` (cache/sessie) en start opnieuw           | rare renderfouten, corrupte cache       |
| `flash-kiosk stop`     | alles uit en **uit laten**                                          | onderhoud                               |
| `flash-kiosk start`    | `kiosk.sh` weer starten                                             | na `stop`                               |
| `flash-kiosk session`  | herstart `lightdm` (hele desktopsessie)                             | compositor/Wayland zelf is stuk         |
| `flash-kiosk shot [p]` | screenshot via `grim` (default `/tmp/kiosk.png`)                    | zien wat het scherm écht toont          |
| `flash-kiosk url`      | print de URL waar de kiosk op staat                                 | controleren of het juiste slot draait   |
| `flash-kiosk logs`     | laatste kiosk-, xsession- en journal-regels                         | uitzoeken waarom hij omviel             |

### Escalatieladder

Ga van licht naar zwaar; stop zodra het beeld terug is.

```bash
PI=100.110.131.31                                  # of .2 / .89

ssh flashpi@$PI "flash-kiosk status"               # 1. wat is er aan de hand
ssh flashpi@$PI "flash-kiosk restart"              # 2. alleen de browser
ssh flashpi@$PI "flash-kiosk hard"                 # 3. launcher + browser
ssh flashpi@$PI "flash-kiosk wipe"                 # 4. profiel weg, schone start
ssh flashpi@$PI "flash-kiosk session"              # 5. desktopsessie
ssh flashpi@$PI "sudo systemctl reboot"            # 6. reboot (komt vanzelf terug)
```

### Screenshot ophalen naar je Mac

```bash
PI=100.110.131.31
ssh flashpi@$PI "flash-kiosk shot /tmp/kiosk.png" && \
  scp flashpi@$PI:/tmp/kiosk.png /tmp/kiosk.png && open /tmp/kiosk.png
```

`grim` heeft de Wayland-sessie nodig. `flash-kiosk` zet `XDG_RUNTIME_DIR` en
`WAYLAND_DISPLAY` zelf, dus over SSH werkt dit gewoon. Roep je `grim` los aan,
dan moet dat er zelf bij:

```bash
ssh flashpi@$PI "XDG_RUNTIME_DIR=/run/user/1000 WAYLAND_DISPLAY=wayland-0 grim /tmp/kiosk.png"
```

### Alle drie in één keer

```bash
for PI in 100.74.132.2 100.88.211.89 100.110.131.31; do
  echo "=== $PI ==="; ssh -o ConnectTimeout=8 flashpi@$PI "flash-kiosk status"
done
```

## Reboot-overleving

Wat er geregeld is zodat een Pi na stroomverlies vanzelf terugkomt:

| Onderdeel            | Waar                                              | Effect                                        |
| -------------------- | ------------------------------------------------- | --------------------------------------------- |
| Autologin (grafisch) | `/etc/lightdm/lightdm.conf` → `autologin-user=flashpi`, `autologin-session=LXDE-pi-labwc` | desktop start zonder inloggen                 |
| Autologin (tty)      | `/etc/systemd/system/getty@tty1.service.d/autologin.conf` | console-sessie zonder inloggen                |
| Kiosk-autostart      | `~/.config/labwc/autostart` → `~/FLASH/flash-kiosk/deploy/kiosk.sh &` | kiosk start bij elke login                    |
| Boot-race fix        | `kiosk.sh` wacht tot `wayland-0` bestaat (max 30s) | geen zwart scherm doordat Chromium te vroeg start |
| Watchdog             | `while true` in `kiosk.sh`                        | Chromium-crash = herstart na 2s               |
| Netwerk              | NetworkManager-profielen (eth0 + `preconfigured` wifi), wifi-land `BE` | verbindt vanzelf, geen wifi-dialoog           |

### Dialogen die zijn uitgezet

- **Eerste-start-wizard (`piwiz`)** en **wachtwoord-nag (`pprompt`)** —
  overschreven met `Hidden=true` in `~/.config/autostart/piwiz.desktop` en
  `~/.config/autostart/pprompt.desktop`. Dit zijn precies de schermen die om
  wifi/land/wachtwoord vragen en over de kiosk komen te staan.
- **Chromium "Herstel pagina's?"** — een harde power-off laat `exit_type` op
  `Crashed` staan. `kiosk.sh` zet `exit_type` bij elke start terug op `Normal`
  vóór het starten, bovenop de `--disable-session-crashed-bubble`-vlag.
- **Infobars / vertaalbalk / update-prompts** — uit via Chromium-vlaggen in
  `kiosk.sh` (`--noerrdialogs --disable-infobars --disable-translate
  --disable-component-update --check-for-update-interval=31536000`).

### Zelfde hardening op een nieuwe/herstelde Pi

```bash
# 1. wizard- en wachtwoord-dialoog uitzetten
mkdir -p ~/.config/autostart
for n in pprompt piwiz; do
  printf '[Desktop Entry]\nType=Application\nName=%s\nExec=/bin/true\nHidden=true\nNoDisplay=true\nX-GNOME-Autostart-enabled=false\n' "$n" > ~/.config/autostart/$n.desktop
done

# 2. kiosk-autostart
mkdir -p ~/.config/labwc
grep -q kiosk.sh ~/.config/labwc/autostart 2>/dev/null || \
  echo '~/FLASH/flash-kiosk/deploy/kiosk.sh &' >> ~/.config/labwc/autostart

# 3. autologin + wifi-land
sudo raspi-config nonint do_boot_behaviour B4      # desktop autologin
sudo raspi-config nonint do_wifi_country BE

# 4. flash-kiosk helper (bron staat in deze repo: docs/pi/flash-kiosk)
#    vanaf je Mac:
#      scp docs/pi/flash-kiosk flashpi@<ip>:/tmp/flash-kiosk
#    daarna op de Pi:
sudo install -m 755 /tmp/flash-kiosk /usr/local/bin/flash-kiosk
```

## Serverkant controleren

Toont een Pi zwart, check dan eerst of de server überhaupt levert — dan weet je
of het aan de Pi ligt of aan Flash:

```bash
SLOT=FLASH-PI-03
curl -s https://flash.cursorpointer.be/api/display/$SLOT            # -> {"cameraId":"...","slot":"..."}
CAM=$(curl -s https://flash.cursorpointer.be/api/display/$SLOT | sed -n 's/.*"cameraId":"\([^"]*\)".*/\1/p')
curl -s https://flash.cursorpointer.be/api/cameras/$CAM/annotated/index.m3u8 | head -3
```

Verwacht: JSON met een `cameraId`, en een playlist die begint met `#EXTM3U`.
Krijg je dat, dan is de server gezond en zit het probleem op de Pi.

Alle drie de slots in één keer:

```bash
for S in FLASH-PI-01 FLASH-PI-02 FLASH-PI-03; do
  J=$(curl -s --max-time 10 https://flash.cursorpointer.be/api/display/$S)
  C=$(echo "$J" | sed -n 's/.*"cameraId":"\([^"]*\)".*/\1/p')
  printf '%s %s -> %s\n' "$S" "$C" \
    "$(curl -s --max-time 10 https://flash.cursorpointer.be/api/cameras/$C/annotated/index.m3u8 | head -1)"
done
```

## URL-regels

Gebruik altijd de publieke URL:

- `https://flash.cursorpointer.be/display/<slot>`

Niet het oude interne doel:

- `http://100.71.177.9:8080/display/<slot>` — geeft lege replies en zwart scherm.

## Flash-appkant (ter referentie)

- Kiosk-route: `/display/:slug`
- Slot → camera via `GET /api/display/:slug`
- Video die de kiosk laadt: `/api/cameras/:cameraId/annotated/index.m3u8`
