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

**What's next:**
- clean up the shader and make it easier to follow & understand