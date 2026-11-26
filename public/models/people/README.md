# Extra pedestrians

Put Mixamo-rigged characters here (`.fbx`, `.glb` or `.gltf`) and reload the game. They join the
crowd and walk with the game's own walk and idle animations, which are retargeted onto each
character automatically.

Getting realistic people (free, needs an Adobe account):

1. Go to https://www.mixamo.com and pick a character (for example a business man or woman, a police
   officer or a construction worker).
2. Download it as **FBX Binary**, **T-pose**, **With Skin**. You don't need to pick an animation.
3. Save the `.fbx` file in this folder.

Rules: the skeleton must use Mixamo bone names (`mixamorig:Hips`, `mixamorig:LeftArm`, …). Check
the license of anything you add. Characters that fail to load are skipped, with a warning in the
browser console.
