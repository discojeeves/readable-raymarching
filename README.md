# Readable Raymarching

Real-time raymarched scenes in GLSL, running in the browser with Three.js. 


## Scenes

- `scenes/basic-raymarching`: SDF shapes, boolean operations, PBR lighting

## Running locally

The scenes load shader files with `fetch`, so they need a local server (opening `index.html` directly won't work):

```sh
npx serve .
```

## License

MIT. See [LICENSE](LICENSE).
