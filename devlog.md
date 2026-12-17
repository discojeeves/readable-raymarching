# Devlog

Notes from building these scenes: what I tried, what broke, and what was hard to learn. Newest entries go at the top.

## 2026-12-02: Project setup

### **What I did:**
- Bones of the github repo (index.html, license, etc)
- live site is up
- Got an old shader of mine I worked on a year-ish ago hooked up

### **What was confusing or broke:**

- Looking back thru the shader code:
  - SDFs: Alphabet soup city over here. Its like its been obfuscated 
  - Smooth operators: what does k represent?
  - Scene section: why is the map function called that?
  
  I could go on for a while. There is def a pattern of unreadable-ness throughout the shader. 

- js code seems pretty good, its repetitive in spots but it works and isnt too hard to follow imo
  - except for the uniforms section, that is hard to understand

### **What's next:**
- clean up the shader and make it easier to follow & understand

## 2026-12-07: Shader cleaup + figuring out code style

### **What I did:**
- Cleaned up SDF, operator, rotation sections of the shader
- Removed dead code
- Determined style rules so I can stay consistent

### **What was confusing or broke:**
- sdBox: abs() folds space so u only deal with one quadrant, then you handle outside distance and inside distance
- Hard to figure out a good balance of var names, comments, docs, stuff like that. Unfortunately, its not as easy as making every variable name 'longer' cuz its still math, and conceptually weird math at that. Splitting expressions up into steps improves readability pretty significantly imo 

### **Whats Next:**
- Fog / volumetrics (i am already lowk behind, I havent been locked in recently. locked out even, if you will 👺)

## 2026-12-10 ... 17: Fog + first real volume march

### **What I did:**
- New volumetrics scene w/ same bones as the first one 
- Distance fog: blend toward a fog color using `exp(-density * distance)` (Beer–Lambert)
- Volume march: small fixed steps through the volume, each step blocks some light and adds some of its own
- Only march where the volume actually is: find where the ray enters/exits a bounding sphere (the math is so weird i still don't fully get it), march between those
- Fog in front of AND behind the volume, stacked back to front as layers
- Switched shaders to `RawShaderMaterial` + GLSL 3.00, renamed them to `.vert`/`.frag` so the linter knows which is which
- Fixed the GUI (js is so weird)

### **What was confusing or broke:**
- Lost a lot of time to GLSL versions. Three.js adds stuff to the top of your shader, so the linter I installed (GLSL Lint extesion on VSCode) and the browser were basically checking two different files
- Crashed the GPU lol. Forgot to set a uniform in JS so step size was 0 → infinite volumeMarch loop → Chrome blocked WebGL until I restarted it. Always give GPU loops a hard max
- Kept mixing up "distance to nearest surface" (SDF) and "how far the ray went" 
- `max` instead of `min` for where the volume ends made it smear all the way to the ground
- sqrt of a negative = NaN, and NaN makes every comparison false, so my "skip this ray" check didn't skip anything
- Layering made no sense at first. I just had to sit with it for a bit to wrap my head around it

### **Whats Next:**
- Noise for density so it looks like a cloud instead of a ball
- Lighting inside volumes 
- I gotta start the first tutorial (raymarching basics) at some point, I'm behind on this. senioritis is in full effect 



