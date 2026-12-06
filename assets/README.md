# Models, animations and textures

The easiest way to change the look is the **Studio** tab in the panel. It works on a phone.

## Studio

1. **Upload** your files in the Library: `.glb` models (soldiers, castles, animation packs) and `.png`, `.jpg` or `.webp` images (ground, background). Limits: 40 MB per model, 12 MB per image, 1 GB in total. Uploads are kept in the data volume, so they survive rebuilds and updates.
2. **Pick what to edit** with the five buttons above the inspector: Red units, Blue units, Red castle, Blue castle or Arena. For units, pick the type (Soldier, Archer, Knight or Giant) at the top of the inspector: each type has its own model, animations and size. The 3D view shows it at its size in the game. Drag to turn it, and pinch or scroll to zoom.
3. **Set it up** in the inspector:
   - **Model**: your model, or the built-in one.
   - **Animations**: which of the model's animations to use for Idle, Walk, Attack, Death and Win. They are matched automatically by name; change any of them by hand. **Built-in movement** uses the game's own (hop, lunge, fall over, jump for joy). Win plays when the team wins a round: from its start, then looped while the WINS banner shows. Use the Idle / Walk / Attack / Death / Win buttons under the 3D view to watch each one.
   - **Extra animation files**: animations from another `.glb` that uses the same skeleton (the same bone names), such as an animation pack made for your character. Its animations then show up in the pickers.
   - **Facing**: turn the model if it walks backwards (180°) or sideways (90° / 270°).
   - **Size**, **Team tint** (how much team color is mixed into the model), **Animation speed** and **Team color**.
   - **Use the same … for blue/red** copies the settings to the other team. **Use the soldier's model** gives an archer, knight or giant the soldier's model; the type still decides its size and how it fights.
   - **Arena**: ground image, how often it repeats, ground tint, background color or image, and the effects.
4. **Test in sandbox** opens the game with your changes in a new tab. Nothing changes on the stream.
5. **Apply to stream** puts the new look on the stream. The game reloads and the round restarts. If you're live, the stream pauses for a few seconds.

Changes are saved as a draft as you go. **Discard changes** goes back to what is on the stream.

## Model checklist

- **`.glb` (one file).** Most tools export it: Blender (File → Export → glTF 2.0, "glTF Binary"), Mixamo via Blender, and most asset stores.
- **A license that allows streaming.** Your own models, or free CC0 packs (Quaternius, Kenney and Poly Pizza have many characters with animations).
- **Size and position are fixed for you.** Models are scaled to the soldier's height (meters or centimeters doesn't matter), centered, and stood on the ground. The faded soldier next to yours in the 3D view shows the size it has in the game.
- **Keep soldiers light: under about 3,000 triangles.** Up to 100 soldiers are on screen, and the Docker renderer has no graphics card. The Studio warns above 3,000 and refuses above 60,000.
- **Animations should be "in place"** (the model doesn't move forward by itself).
- **Animations are turned into poses**, about 12 per second, when the game loads. They play slightly stepped, but drawing them costs almost nothing. Attack animations are stretched over one sword swing (0.6 s). Win animations keep up to 24 poses: one longer than 2 seconds plays at its normal speed, but more stepped.
- **Materials are simplified** to cheaper lighting (no metal or reflections) to keep the stream smooth. Colors and textures are kept.
- **Castles** are fitted into the castle's space. Their own animations, if any, loop.

## The assets folder (optional)

Files placed in this folder on the server also show up in the Library, marked "assets folder". `.gltf` files work here if their `.bin` and textures sit next to them. Use letters, digits, `-` and `_` in names; no spaces.

`theme.json` in this folder is the built-in look, used until you apply something in the Studio. Applying saves the look to the data volume, and that wins from then on. You can still edit by hand: everything the Studio sets is in that file.

```json
{
  "background": "#14181f",
  "ground": { "texture": "grass.png", "color": "#ffffff", "repeat": 2 },
  "red": {
    "color": "#e53935",
    "units": {
      "soldier": {
        "model": "knight.glb", "anims": ["knight-animations.glb"], "scale": 1, "turn": 0, "tint": 0.5, "speed": 1,
        "clips": { "idle": "Idle", "walk": "Walk", "attack": "Sword_Slash", "death": "Death", "win": "Victory" }
      },
      "giant": { "model": "ogre.glb" }
    },
    "base": { "model": "", "scale": 1, "turn": 0, "tint": 0.4 }
  },
  "blue": { "...": "the same keys as red" },
  "effects": { "particles": true, "shadows": true, "shake": true }
}
```

The unit types are `soldier`, `archer`, `knight` and `giant`; a type you leave out uses its built-in look. Older files with one `"unit"` per team still work: that becomes the soldier. `clips` takes an exact animation name (what the Studio writes) or words separated by `|` matched against the names, ignoring case (`"walk|run"`). An empty value means built-in movement. After editing a file by hand, press **Admin → Models & textures → Reload game**.

The teams are still called RED and BLUE whatever colors you pick, because viewers type `!red` and `!blue`.

## Built-in animations and effects

These work with every model:

- units drop in from the sky and land with a dust puff (a giant shakes the camera)
- archers draw their bow and shoot arrows that fly in an arc
- built-in movement for any animation a model doesn't have: hop and waddle when walking, lunge when attacking, fall over when dying
- a hit makes a soldier flash and get knocked back
- dead soldiers sink away, with debris
- castles shake when hit, smoke when badly damaged, and collapse with an explosion
- the winners turn to the camera and jump (or play their Win animation), confetti falls, and the WINS banner pops in
- health bars show a white trail of recent damage
- flags wave on the built-in castles
