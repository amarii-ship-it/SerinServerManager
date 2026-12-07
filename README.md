# Serin Server Manager

Run Minecraft servers on your own PC, with the simple controls of a hosting panel.

In the app it's called **Serin Manager**. On your PC, search for **Serin Server Manager**.

## What it does

- Creates Vanilla, Paper, Purpur, Fabric, Forge and NeoForge servers.
- Imports a server from a host (PebbleHost, BisectHosting and others) from its `.zip`.
- Imports Modrinth modpacks, from search or a `.mrpack` file.
- Downloads the right Java version by itself.
- Checks for problems before starting: EULA, port in use, low memory, missing mod dependencies, client-only mods.
- Watches the console for crashes, lag and errors, and offers one-click fixes.
- Mods, plugins and datapacks from Modrinth, with dependencies and updates.
- Exports your modpack as `.mrpack` so friends can install the same mods.
- Backups (manual and automatic), players (whitelist, ops, bans), files, config, MOTD editor.

## Where things are stored

Everything lives in one folder: `Serin Server Manager` in your user folder
(for example `C:\Users\you\Serin Server Manager`).

- `servers/` one folder per server, a normal Minecraft server folder
- `backups/` zip backups
- `runtime/` Java, downloaded automatically
- `recycle/` files deleted in the app, so Undo works

## Running from the source

Needs [Node.js](https://nodejs.org) 20 or newer.

```
npm install
npm start
```

## Installing

Download `Serin Server Manager Setup x.y.z.exe` from the
[Releases page](https://github.com/amarii-ship-it/SerinServerManager/releases) and run it.
The app checks for updates on launch and every 6 hours.

## Publishing an update

1. Raise `version` in `package.json` (for example `0.1.0` to `0.2.0`).
2. Commit, then tag and push: `git tag v0.2.0 && git push origin main --tags`.

GitHub Actions builds the installer on Windows and publishes the release.
Installed copies download it and offer a restart.

## Building the Windows installer yourself

On a Windows PC with Node.js installed:

```
npm install
npm run dist
```

The installer appears in `dist/` as `Serin Server Manager Setup 0.1.0.exe`.

## Engine only (for a future remote panel)

The app is a desktop window around a small local engine. The engine can run on its own:

```
npm run engine
```

It serves the same interface at `http://127.0.0.1:8765`. It only accepts connections from
this PC. Remote access needs sign-in, which isn't built yet.
