# Custom car model

Drop a glTF binary here named `car.glb` and reload the game. It replaces the default car.

- Use a model you have the rights to use (check its license and any vehicle trademarks).
- The game auto-fits it: it turns the long axis to face forward, scales the car to 4.8 m, and sets it on the ground.
- Wheels are found by node names containing `wheel`, `tire` or `tyre`. The cockpit camera is placed behind a node named like `steering…` if there is one.
- URL tweaks: `?carYaw=180` if the car drives backwards, `?carLength=4.6` to change its length in metres.
