# Audio assets

All audio in this directory is third-party Creative Commons / CC0 material.
Nothing here is synthesized — the synthesized layers live in
`src/game/synth-audio.ts` and are generated at runtime by the Web Audio API.

## Sound effects — Kenney "RPG Sound Pack"

- Source: https://opengameart.org/content/50-rpg-sound-effects
- Author: Kenney (https://kenney.nl)
- License: CC0 1.0 Universal (public domain dedication)
- Files used: `footstep00/03/05/08.ogg`, `metalClick.ogg`, `metalLatch.ogg`,
  `bookFlip1.ogg`, `handleCoins.ogg`, `creak1.ogg`, `cloth1.ogg`,
  `knifeSlice.ogg`, `doorClose_1.ogg`

Renamed on copy to describe their role in the game:

| File | Original | Used for |
| --- | --- | --- |
| `step-0..3.ogg` | `footstep00/03/05/08.ogg` | player footsteps, rotated randomly |
| `click.ogg` | `metalClick.ogg` | UI click |
| `latch.ogg` | `metalLatch.ogg` | echo pulse body, hunter alert |
| `page.ogg` | `bookFlip1.ogg` | freeze / phase pickup |
| `pickup-coin.ogg` | `handleCoins.ogg` | all pickups |
| `creak.ogg` | `creak1.ogg` | death |
| `cloth.ogg` | `cloth1.ogg` | speed pickup |
| `slice.ogg` | `knifeSlice.ogg` | death |
| `door-close.ogg` | `doorClose_1.ogg` | wall impact |

## Ambient beds

| File | Source | License |
| --- | --- | --- |
| `bed-dark.ogg` | https://opengameart.org/content/dark-ambient-loop-13 | CC0 |
| `bed-cavern.ogg` | https://opengameart.org/content/dark-cavern-ambient | CC0 |
| `bed-tension.ogg` | https://opengameart.org/content/ambient-horror-track-01 | CC0 |

The three beds are played simultaneously and crossfaded by danger level
(`SynthAudio.setDanger`), so the music itself tells the player how close a
hunter is: calm → cavernous → tense.
