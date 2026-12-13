#version 300 es
in vec3 position;
in vec2 uv;

//three.js sets this
uniform mat4 modelViewMatrix;
uniform mat4 projectionMatrix;

out vec2 vUv;

void main() {
    vec4 worldPos = modelViewMatrix * vec4(position, 1.0);

    // output vertex pos
    gl_Position = projectionMatrix * worldPos;

    vUv = uv;
}