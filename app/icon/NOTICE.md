# App icon

`DSHProxy.ico` (Windows, 16–256 px) and `favicon-32.png` are original artwork drawn
programmatically for this project: a brass compass needle over a dark night sea.
There is no third-party art in them, so they can be published with the source.

`DSHProxy.ico` is the source: seven frames, 16 to 256 px. `favicon-32.png` is its
32 px frame saved as a PNG (the sign-in page's icon). No generator is kept in the
repository; the shapes are simple vector primitives (rounded plate, compass ring,
two needle triangles, swell path), so they stay legible from 16 px up. The apps draw
the same mark in code (`AppMark` in `app/Skin.cs` and in
`app-macos/Sources/DSHProxyApp/Components.swift`).

## Personal variant (not in this repository)

Earlier local builds used a personal icon taken from the owner's own icon set.
That file (`DSHProxy-personal.ico`) and its notice are deliberately excluded from
the git repository and are not published: the artwork belongs to a third party and
is licensed only for personal, non-distributed use.
