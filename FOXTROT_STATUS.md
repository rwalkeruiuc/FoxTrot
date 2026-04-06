# FoxTrot — Project Status for AI Agents

**Last updated: 2026-04-06**

---

## IMPORTANT: Architecture Pivot

The original `README.md` describes FoxTrot as a **webapp** (Fastify API + React frontend, no game modification). That plan has been **superseded**.

The **current active work** is an **in-game integration**: FoxTrot is being built directly into the SSBM game binary via gecko codes (ASM injection), so the Tournaments / Friends / Challenges / Button Remap UI lives inside the game itself rather than a separate website. The webapp backend may still be used as a server, but the UX layer runs inside Dolphin.

---

## Current Focus: In-Game Scene System

Location: `game/slippi-ssbm-asm/`

This is the active engineering area. Everything below refers to this directory unless stated otherwise.

---

## What FoxTrot Does (In-Game)

When the player clicks "Online Play" in the title menu, instead of entering Slippi's built-in online submenu, they enter a **FoxTrot scene** that will eventually display:

- Tournaments
- Friends
- Challenges / Matchmaking
- Button Remapping

The scenes are implemented as **m-ex minor scenes** inside major scene 8 (Slippi Online), patched via gecko codes.

---

## Completed Work

### 1. Scene Infrastructure (Sessions 1 & 2)

**File:** `Online/Slippi Online Scene/main.asm`

#### CSSSceneDecide early bypass
- Injects 3 instructions BEFORE `branchl r12, 0x801baad0` in `CSSSceneDecide`
- Reads `OFST_R13_ONLINE_MODE(r13)` and branches to `CSSSceneDecide_Adv_IsFoxTrot` when `ONLINE_MODE >= 4` (CHALLENGES=4, TOURNAMENTS=5, FRIENDS=6, BUTTON_REMAP=7)
- Without this, Slippi's SceneDecide runs first, detects "not connected," and writes CSS exit before FoxTrot can redirect
- **Status: CONFIRMED WORKING** — verified in assembled output

#### CSSSceneDecide_Adv_IsFoxTrot block
- Writes `FOXTROT_MINOR_SCENE_ID + 1 = 7` to `SceneInfo.offset_5` (0x80479D35)
- Branches to `CSSSceneDecide_Exit`
- Effect: skips CSS entirely and enters FoxTrot minor scene 6
- **Status: CONFIRMED WORKING** — verified in assembled output

#### OnlineModeOptionSelected injection (0x8022D88C)
- File: `Online/Menus/TitleMenu/OnlineModeOptionSelected.asm`
- When title menu's "Online Play" (option 2) is clicked, bypasses the Slippi submenu entirely
- Sets `ONLINE_MODE = TOURNAMENTS(5)`, clears `FOXTROT_EXIT`, calls `Event_StoreSceneNumber(8)` to enter major scene 8
- **Status: CONFIRMED WORKING** — verified in deployed output

#### FoxTrot minor scene struct (minor scene 6)
- Added to `Slippi_MinorSceneStruct` in `main.asm`
- Final layout:
  ```asm
  .byte 6          # minor_id = FOXTROT_MINOR_SCENE_ID
  .byte 3          # heap_kind
  .align 2
  bl FoxTrotScenePrep      # converted to function pointer by PointerConvert
  bl FoxTrotSceneDecide    # converted to function pointer by PointerConvert
  .byte 0x20       # Common Minor ID = MNRKIND_CLSCSPLSH (32)
  .align 2
  .long 0x00000000  # load_data = null (same as Results minor)
  .long 0x00000000  # unload_data = null
  ```
- Common Minor ID `0x20` (CLSCSPLSH) chosen because:
  - Kind `80` (GamePrep) registers connection-checking GObj that writes 0x01 to SceneInfo[5] every frame → kicks FoxTrot to CSS immediately
  - Kind `5` (RST/Results) also has auto-advance GObj with same problem
  - Kind `0x20` (CLSCSPLSH) is the same as working Splash minor (minor 4); no interfering GObj writes

#### FoxTrotScenePrep + load_data
- `FoxTrotScenePrep` remains a safe minimal `backup / restore / blr`
- The FoxTrot minor scene now points `load_data` at `FoxTrotTournaments.dat`
- m-ex's minor-scene file loader should `Archive_LoadFile` that archive, resolve `mnFunction`, and overload the scene's `minor_load/minor_think/minor_exit` handlers from the compiled C module
- Effect: entering FoxTrot minor scene 6 should attempt to show the **actual Tournaments screen**, not just a black placeholder, assuming the `.dat` file is available in Dolphin's file path

#### FoxTrotSceneDecide (full implementation)
```asm
FoxTrotSceneDecide:
backup
lbz  r3, OFST_R13_FOXTROT_EXIT(r13)
cmpwi r3, 1
beq  FT_DO_EXIT
li   r3, 0
branchl r12, 0x8018F640    # Pad_GetDown(0)
andi. r3, r3, 0x0200        # PAD_BUTTON_B = 0x0200
bne  FT_DO_EXIT
load r4, 0x80479d30
li   r3, 7                  # FOXTROT_MINOR_SCENE_ID + 1
stb  r3, 0x5(r4)            # → stay in FoxTrot minor scene
b    FT_DECIDE_DONE
FT_DO_EXIT:
li   r3, 0
stb  r3, OFST_R13_FOXTROT_EXIT(r13)
load r4, 0x80479d30
lbz  r3, 0x2(r4)            # SceneInfo.major_prev
branchl r12, 0x801a42e8     # Scene_SetNextMajor(major_prev)
branchl r12, 0x801a42d4     # Scene_ExitMajor()
FT_DECIDE_DONE:
restore
blr
```

### 2. Build & Deployment

**File:** `build-netplay.bat`

Updated to auto-deploy after build:
```bat
gecko build -c netplay.json -defsym "STG_EXIIndex=1" -batched
copy /Y "Output\Netplay\GALE01r2.ini" "%APPDATA%\Slippi Launcher\netplay\Sys\GameSettings\GALE01r2.ini"
copy /Y "Output\Netplay\GALJ01r2.ini" "%APPDATA%\Slippi Launcher\netplay\Sys\GameSettings\GALJ01r2.ini"
```

**Critical deployment note:** Slippi Launcher reads gecko codes from:
```
%APPDATA%\Slippi Launcher\netplay\Sys\GameSettings\GALE01r2.ini
```
NOT from `Output\Netplay\GALE01r2.ini`. Failing to deploy to the Launcher path means no changes ever take effect. This was the root cause of multiple test sessions showing no progress.

---

## Bug Fixes Applied (Session 2)

### Bug 1: `blrl` at start of scene functions
- `blrl` = "branch to LR and set LR to next instruction"
- When a function is called via function pointer (CTR-based `bctrl`), LR already holds the return address. `blrl` immediately jumps back to caller — entire function body is unreachable dead code.
- Fix: removed `blrl` from `FoxTrotScenePrep` and `FoxTrotSceneDecide`
- Note: `blrl` IS correct for the data-label trick (`bl LABEL; mflr r3`) but must NOT appear at the start of functions called as function pointers

### Bug 2: Wrong Common Minor ID
- Kind `80` (GamePrep m-ex extension) registers a Slippi connection-checking GObj. That GObj writes `0x01` to `SceneInfo[5]` every frame, overriding FoxTrot's "stay" value of 7.
- Kind `5` (Results) also has an auto-advance GObj with the same problem.
- Fix: use `0x20` (CLSCSPLSH = Classic Splash), which has no interfering GObj behavior.

### Bug 3: Wrong exit mechanism in FoxTrotSceneDecide
- Old code wrote `ExitSceneID=40` to `SceneInfo[5]`, which would try to enter minor scene 39 (MNRKIND_CAMWARN), not exit the major scene.
- The game does NOT use SceneDecide's r3 return value for transitions.
- Fix: call `Scene_SetNextMajor(major_prev)` then `Scene_ExitMajor()` per m-ex API.

### Bug 4: Invalid Minor Data pointers
- `bl FoxTrotSceneData` with `blrl; .long 0` is not a valid m-ex data structure.
- Fix: use `.long 0x00000000` directly in the struct (PointerConvert leaves non-`bl` instructions as-is = null pointer). Same pattern as Results minor scene.

---

## Current Blocking Issue

### FN_OnReturnFromOnline showed Slippi submenu on every return from major scene 8

**File:** `Online/Menus/TitleMenu/OnMenuPrep.asm` (~line 134)

Previously, when major scene 8 exited, `FN_OnReturnFromOnline` always opened the 7-item Slippi submenu with `ONLINE_MODE` as the selected option.

That led to the confusing freeze path: after leaving FoxTrot, the player landed in Slippi's submenu, clicked again thinking they were on the title menu, entered Slippi CSS instead of FoxTrot, and then hit B while Slippi networking was waiting on a server path FoxTrot never intended to use.

**FN_OnReturnFromOnline code:**
```asm
FN_OnReturnFromOnline:
blrl
branchl r12, FG_UserDisplay
mflr REG_FG_USER_DISPLAY
li r0, 8                            # submenu 8 = Online Play
stb r0, 0(r31)
li r3, 0x8
lbz r4, OFST_R13_ONLINE_MODE(r13)  # selected option = ONLINE_MODE
branchl r12, 0x80229938             # MainMenu_CheckIfOptionIsUnlocked
cmpwi r3, 0
lbz r3, OFST_R13_ONLINE_MODE(r13)
bne FN_OnReturnFromOnline_SET_SELECTED_INDEX
addi r12, REG_FG_USER_DISPLAY, 0x10
mtctr r12
bctrl
FN_OnReturnFromOnline_SET_SELECTED_INDEX:
stb r3, 0x1(r31)
branch r12, 0x801b136c
```

**Current fix in source:** FoxTrot now preserves `ONLINE_MODE >= 4` on exit, and `FN_OnReturnFromOnline` checks for FoxTrot modes before calling `FG_UserDisplay`. If the return came from FoxTrot, it skips the Slippi submenu and returns directly to the title menu with **Online Play** highlighted.

**Status:** SOURCE UPDATED, NOT YET BUILT/VERIFIED IN THIS SESSION.

---

## Next Steps (Ordered)

1. **Build and test the updated scene flow** — verify title menu `Online Play` enters FoxTrot and the actual Tournaments UI appears.
2. **Verify `FoxTrotTournaments.dat` is in Dolphin's load path** — source now references it, but runtime still depends on the archive being where `Archive_LoadFile` can find it.
3. **If Tournaments still does not render, inspect m-ex overload path** — confirm `mnFunction` is being found and `minor_load/minor_think/minor_exit` are replacing the FoxTrot minor handlers.
4. **After B from Tournaments, confirm clean return to title menu** — no Slippi submenu and no CSS freeze path.
5. **After Tournaments works, generalize FoxTrot scene selection** — Challenges/Friends/Button Remap can follow the same load_data pattern.

---

## Key Technical Reference

### m-ex Scene System

**SceneInfo struct at `0x80479D30`:**
| Offset | Field | Description |
|--------|-------|-------------|
| +0 | major_curr | Current major scene ID |
| +1 | major_next | Next major scene ID |
| +2 | major_prev | Previous major scene ID |
| +3 | minor_curr | Current minor scene ID |
| +4 | minor_next | (next minor) |
| +5 | minor_prev | **All Slippi code writes here for minor transitions** |

**Scene transition conventions:**
- Stay in minor X: write `(X + 1)` to `SceneInfo[5]`
- Go to minor Y: write `(Y + 1)` to `SceneInfo[5]`
- Exit major scene: `Scene_SetNextMajor(target)` then `Scene_ExitMajor()`

**API function addresses:**
```
0x801a42a0  Scene_SetNextMinor(int minor_id)
0x801a42d4  Scene_ExitMajor()
0x801a42e8  Scene_SetNextMajor(int major_id)
0x801a4b60  Scene_ExitMinor()
0x8018f640  Pad_GetDown(int port) → PAD bitmask
0x80016BE0  Archive_LoadFile (use this for .dat loading)
0x80017550  FN_EXIFileLoad (EXI variant — do NOT use for archives)
```

**MINOR_KIND values (Common Minor ID in struct):**
```
0=TITLE, 1=MNMA, 2=MATCH, 3=SUDDEATH, 4=TRAIN, 5=RST(Results),
6=X6, 7=DB, 8=CSS, 9=SSS, 10=XA, 11=TYGAL, 12=TYLOT, 13=TYCOL,
14=ADVSPLSH, 15=TYFALL, 16=ADVCGRT, 17-27=VI1-VI11, 28=OP,
29=1PENDMV, 30=HOWMV, 31=OMAKE, 32=CLSCSPLSH, 33=ALSPLSH, 34=GMOV,
35=SOON, 36=PROG, 37=CHLG, 38=CARD, 39=STAFF, 40=CAMWARN, 41=NULL
80=m-ex extension: Game Prep (registers Slippi connection-check GObj — DO NOT USE for FoxTrot)
```

### ONLINE_MODE values (OFST_R13_ONLINE_MODE = r13 - 0x5060)
```
0=RANKED, 1=UNRANKED, 2=DIRECT, 3=TEAMS,
4=CHALLENGES, 5=TOURNAMENTS, 6=FRIENDS, 7=BUTTON_REMAP
```
FoxTrot modes are ONLINE_MODE >= 4. The check `cmpwi r3, ONLINE_MODE_CHALLENGES; bge FoxTrot` is used throughout.

### FOXTROT_EXIT flag
- `OFST_R13_FOXTROT_EXIT = r13 - 0x506C`
- Set to 1 by C scene code to trigger exit from FoxTrot minor scene
- Cleared to 0 on exit by FoxTrotSceneDecide

### MinorScene struct layout (stride = 0x18 bytes)
```
+0x00  minor_id (byte)
+0x01  heap_kind (byte)
+0x02  padding (.align 2)
+0x04  ScenePrep function pointer (absolute)
+0x08  SceneDecide function pointer (absolute)
+0x0C  minor_kind byte (Common Minor ID)
+0x0D  padding (.align 2 = 3 bytes)
+0x10  load_data pointer
+0x14  unload_data pointer
```

### PAD button bitmask
```
PAD_BUTTON_B = 0x0200
```

---

## File Map (game/slippi-ssbm-asm/)

| File | Purpose |
|------|---------|
| `Online/Slippi Online Scene/main.asm` | Core scene system — FoxTrot minor scene struct, FoxTrotScenePrep, FoxTrotSceneDecide, CSSSceneDecide bypass |
| `Online/Menus/TitleMenu/OnlineModeOptionSelected.asm` | Injection at 0x8022D88C — intercepts title menu "Online Play" click, sets ONLINE_MODE=TOURNAMENTS, enters major scene 8 |
| `Online/Menus/TitleMenu/OnMenuPrep.asm` | FN_OnReturnFromOnline (line ~134) — fires when major scene 8 exits; always shows Slippi submenu (NEEDS FIX) |
| `build-netplay.bat` | Build + deploy script; runs gecko assembler then copies to `%APPDATA%\Slippi Launcher\...` |
| `netplay.json` | gecko build config |
| `FOXTROT_SCENE_CHANGES.txt` | Detailed change log with all session 1 & 2 changes, bug fixes, and scene system notes |
| `Output/Netplay/GALE01r2.ini` | Assembled gecko codes (build output — not the deployed copy) |

---

## Testing Flow (After FN_OnReturnFromOnline Fix)

1. Launch game via Slippi Launcher
2. On title menu, click **Online Play** (the title menu button, not the Slippi submenu)
3. Should enter FoxTrot minor scene 6 → **Tournaments screen** from `FoxTrotTournaments.dat`
4. Press **B** → should return to title menu with **Online Play** highlighted (no Slippi submenu)

If step 3 shows Slippi CSS or Slippi menus, the bypass is not firing. Check `ONLINE_MODE`.
If step 3 is still a black screen, the FoxTrot minor scene is entering but the `.dat` module is not being found or overloaded.
If step 4 shows the Slippi submenu, the updated `FN_OnReturnFromOnline` path is not in effect.

---

## What Was NOT Changed

- The webapp code in `apps/api/` and `apps/web/` is untouched. Whether it gets used as a backend for the in-game scenes is TBD.
- Slippi Launcher itself (Electron app) has NOT been forked or modified yet. Renaming productName is planned but not done.
- The `.dat` file assets for FoxTrot scenes do not exist yet.
