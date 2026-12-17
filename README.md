# BODY PONG! — 2-Player Side-by-Side Webcam Arcade

A neon 2-player webcam Pong & Smash Volley arcade game powered by **60fps dual-person MediaPipe Pose tracking** with zero-swap spatial Left/Right zone locking.

## Game Modes
1. **Classic Duel Pong** — Classic Left vs Right neon paddle duel with spin/English curves, escalating rally speed, and two body control styles:
   - **Hand Elevator:** Raise/lower either hand relative to your own body height (fair for tall & short players side-by-side!).
   - **Squat & Jump:** Squat and stretch/jump to drive your paddle with your whole body!
2. **Smash Volley** — Side-by-side neon arcade volleyball! A glowing net splits the screen to match your webcam split — step laterally and swat/headbutt the ball over the net with velocity smash boosts!

## Features
- **Zero-Swap Dual-Person Tracking:** Spatial Left/Right torso partitioning guarantees Player 1 (Left) and Player 2 (Right) never swap IDs.
- **2P Side-by-Side or 1P vs AI Bot:** Play solo against an adaptive neon bot or step in with a friend.
- **Firefox-Safe & Low-Latency:** Automatic WASM SIMD mode on Firefox + slow-GPU fallback + `requestVideoFrameCallback`.
- **Hands-Free Start / Rematch:** Raise your hand overhead to serve and rematch from across the room — plus full keyboard fallback (`W/S/A/D` & Arrow keys).
