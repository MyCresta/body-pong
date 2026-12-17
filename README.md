# BODY PONG! — 2-Player Side-by-Side Webcam Arcade

A neon 2-player webcam Pong and Smash Volley game with local MediaPipe Pose tracking.

## Game Modes
1. **Classic Duel Pong** — Classic Left vs Right neon paddle duel with spin/English curves, escalating rally speed, and two body control styles:
   - **Hand Elevator:** Raise/lower either hand relative to your own body height (fair for tall & short players side-by-side!).
   - **Squat & Jump:** Squat and stretch/jump to drive your paddle with your whole body!
2. **Smash Volley** — Side-by-side neon arcade volleyball! A glowing net splits the screen to match your webcam split — step laterally and swat/headbutt the ball over the net with velocity smash boosts!

## Features
- **Two-player camera setup**. Stand in the middle of your own half of the preview with both shoulders and your active wrist visible. Each half has an independent tracker. Stand upright when selecting Squat & Jump. Use Recalibrate if you change position.
- **2P Side-by-Side or 1P vs AI Bot:** Play solo against an adaptive neon bot or step in with a friend.
- **Firefox-Safe & Low-Latency:** Automatic WASM SIMD mode on Firefox + slow-GPU fallback + `requestVideoFrameCallback`.
- **Hands-Free Start / Rematch:** Raise your hand overhead to serve and rematch from across the room — plus full keyboard fallback (`W/S/A/D` & Arrow keys).
