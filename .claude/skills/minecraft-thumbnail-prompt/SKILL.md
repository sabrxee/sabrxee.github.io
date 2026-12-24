---
name: minecraft-thumbnail-prompt
description: Turn a video idea into a ready-to-paste image-generator (ChatGPT) prompt for a Minecraft YouTube thumbnail featuring the user's own character. Use whenever the user asks for a Minecraft thumbnail or thumbnail prompt.
---

# Minecraft Thumbnail Prompt Maker

Output a PROMPT, not an image. The user pastes it into ChatGPT with two attachments: IMAGE 1 = their character (a full-body 3D skin render works best), IMAGE 2 = a reference thumbnail showing the look they want (optional). Always remind them to attach these.

## Workflow
1. Take the video idea/title. Ask at most one question, only if the core visual is unclear.
2. Pick ONE style (A-D).
3. Fill the template. Reply with just the prompt in a code block, plus one line naming the style and one alternative. Keep it short.

## What the reference thumbnails do
From three phone screenshots of channel video lists.

- **One instant idea.** The picture alone shows the video: a prison, an underworld, a city, two armies.
- **Huge scale.** Small hero against something enormous: a citadel, a pit, endless rows.
- **No added text** on the biggest examples (7M-36M views). The title does the talking.
- **Hero is easy to find:** large, bright, on the left third or dead center, in a color the background does not use (lime hero on purple/grey/orange; purple hero on teal/gold).
- **Depth in 3 layers:** foreground ledge + hero, midground action, glowing background landmark.
- **Leading lines** (bridges, rows, rings, lava streaks) converge on one bright focal point.
- **One held item**, oversized, enchanted/diamond (pickaxe, sword, mace).
- **Cinematic render:** real Minecraft blocky models, shader-style volumetric light, haze, bloom, saturated color, painterly epic skies.
- **Brand consistency:** same character, similar placement, video after video.
- The smaller channel (59K-203K) used split screens, red circles, tooltip text and busier layouts. Its best video (203K, "Without Armor") had one clear hook: a big empty armor icon. View gaps mostly reflect channel size and audience, so treat this as a style pattern, not proof of cause.

General guidance: check readability at phone size; 3 words or fewer if text is used; A/B test with YouTube Studio "Test & Compare".

## Styles
- **A: Vista** (explore, build, escape, prison). Hero on left third, 3/4 back view on a ledge, looking into a gigantic world filling the right two thirds.
- **B: Ruler** (war, power, civilization). Hero centered, facing camera, waist-up to full body, symmetrical background, landmark behind the head.
- **C: Single hook** (challenge, "without X", "only X"). Hero on one side, ONE huge object or icon on the other that states the rule. Red circle/arrow only if asked.
- **D: Abyss** (mystery, "beyond", discovery). Very small hero silhouette at bottom center, colossal glowing structure radiating outward.

## Prompt template
```
Create a Minecraft YouTube thumbnail, 16:9 landscape (1280x720 safe).

IMAGE 1 is my Minecraft character. IMAGE 2 is a reference thumbnail.
From IMAGE 2 copy only the layout, camera angle, lighting and color mood. Do not copy its character, skin, crown, logos or text.

CHARACTER (most important): Treat IMAGE 1 as a rigid 3D game model. Same skin, same pixels, same colors, same face. Head, hat, body, arms and legs are hard-edged cuboids with flat square pixel textures. Pose it only by rotating whole limbs at the joints, like a Blender Minecraft rig. No added facial features, fingers, muscles, cloth folds, rounded edges, plastic or clay shine, or repainted details. Simple soft shading so each pixel stays sharp. This is the ONLY featured character.

CONCEPT: [one sentence: what the viewer must understand in 1 second]

COMPOSITION: [style A-D: hero position, size in frame, pose, view angle]. Hero holds one oversized [item]. Foreground: [ledge/ground]. Midground: [action]. Background: [one huge glowing landmark]. Lines lead the eye to [focal point].

COLOR & LIGHT: Background mainly [2 colors that contrast with my skin]. Bright rim light on the hero so they separate from the background. Cinematic shader lighting, volumetric rays, atmospheric depth, high saturation and contrast.

STYLE: High-end 3D Minecraft render; all world geometry made of blocks; epic sense of scale.

RULES: No text, no logos, no watermark, no UI, no extra characters, no split screen. Keep the bottom-right corner free of important detail (video length badge). Readable as a tiny phone thumbnail.
```

## Rules
- If the user gives no reference image, delete the IMAGE 2 lines. If they show you one, choose composition and colors from it.
- If the character looks AI-made: generate the background with no character (leave a space for it), then place a real render of the skin (Blockbench, or Blender with a Minecraft rig) on top in Photopea or Canva. This is the only way to get the skin exact.
- One character avatar by default. Add tiny distant anonymous crowds only if the user asks or agrees; then drop "no extra characters".
- Never copy another creator's skin, crown, mascot or exact thumbnail; borrow technique only.
- Style C with an icon, or requested text: edit the RULES line to allow exactly that.
- Pick background colors from the user's skin. If unknown, tell ChatGPT: "choose background colors that contrast with the attached skin".

## Follow-up fixes (paste into the same ChatGPT chat)
- Skin wrong: "Redo only the character. Copy IMAGE 1 exactly: sharp cube edges, flat square pixels, no smoothing or invented detail. Keep everything else the same."
- Hero lost: "Make the hero 30% larger and darken the area behind them. Change nothing else."
- Too busy: "Remove small details; keep one landmark and one item."
- Not blocky: "Rebuild all scenery from Minecraft blocks."
