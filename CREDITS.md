# Créditos

- **Sistema de avatar modular y modelos del avatar** (piezas GLB, esqueleto Mixamo y poses): [Wawa Sensei — r3f-ultimate-character-configurator](https://github.com/wass08/r3f-ultimate-character-configurator). El repositorio original no declara licencia; se usan los modelos con su atribución. Si el autor lo solicita, basta con borrar `public/models/avatar/` y el avatar vuelve al personaje de respaldo.
- **Naturaleza (árboles, arbustos, flores, rocas y losas de los caminos)**: [Stylized Nature MegaKit](https://quaternius.com/) de Quaternius, CC0. Optimizado con `scripts/build-nature.mjs`.
- **Casas del pueblo**: piezas del [Medieval Village MegaKit](https://quaternius.com/) de Quaternius, CC0. Montadas con `scripts/blender/houses.py` y optimizadas con `scripts/build-glb.mjs`.
- **Misu**: modelo "Casual Assassin Cat" de Sketchfab (licencia gratuita que permite modificarlo; autor y enlace pendientes de añadir). Sin la base ni la hierba, con esqueleto y animaciones propias (`scripts/blender/misu.py`).
- **Trotamundos** (chico, chica y pequeño): personajes originales hechos para este proyecto con `scripts/build-hero.mjs` y `scripts/hero/`.
- **Robot Claude**: diseño de Domingo (la primera versión salió de Tripo). El modelo actual, su esqueleto y sus animaciones se construyen con `scripts/build-robot.mjs`.
- **Animaciones del personaje** (andar, correr, esprintar, saltar, agacharse, voltereta, nadar): [Universal Animation Library](https://quaternius.com/) de Quaternius, CC0. Pasadas al esqueleto del avatar con `scripts/retarget-ual.mjs`.
- Modelos de Sketchfab, licencia [CC-BY 4.0](http://creativecommons.org/licenses/by/4.0/) (reducidos de polígonos y texturas para la web):
  - "[Cartoon fallen tree](https://sketchfab.com/3d-models/cartoon-fallen-tree-85be5e12759d460cb5f1f0d7a4c109b6)" de [neon_dust](https://sketchfab.com/h_miller).
  - "[Mossy stump](https://sketchfab.com/3d-models/mossy-stump-0b49ee049edd4927bbd9445f0e646bc1)" de [neon_dust](https://sketchfab.com/h_miller).
  - "[[Stylized] Tree stump](https://sketchfab.com/3d-models/stylized-tree-stump-00c944f33e1046fdb16506ece49a3914)" de [metrosp](https://sketchfab.com/metrosp).
  - "[Stylized Mini Floating Island](https://sketchfab.com/3d-models/stylized-mini-floating-island-48ef6c69479541d3b4aed13ff7290ff8)" de [Tom Verbeeck](https://sketchfab.com/VerbeeckTom).
- **Hierba**: hoja fina y curvada inspirada en [three-grass-demo](https://github.com/James-Smyth/three-grass-demo) de James Smyth (MIT); normal +Y por las dos caras, contraluz y sombra por hoja tomados de `GrassField` en [stylized-components](https://github.com/cortiz2894/stylized-components) de Christian Ortiz (MIT).
- **Rayos de sol** (`src/godrays.ts`): adaptación de `VolumetricLightPass` de [stylized-components](https://github.com/cortiz2894/stylized-components) de Christian Ortiz (MIT).
- **Dirección de arte**: inspirada en el estilo de *Petit Island* (Xelo Games): colores saturados y soleados, copas de árbol redondas, geometría sencilla.
- **three.js**, **postprocessing** (pmndrs), **gltf-transform**, **Draco**.

## Técnicas de la tormenta (src/storm)

Código propio, a partir de estas referencias:

- Superficies mojadas y ondas de lluvia: Sébastien Lagarde, serie *Water drop* (Remember Me). Lluvia y salpicaduras: Natalya Tatarchuk, *Artist-Directable Real-Time Rain Rendering* (ATI, 2006).
- Nubes por raymarching: Andrew Schneider, *The Real-Time Volumetric Cloudscapes of Horizon Zero Dawn* (2015); integración por pasos de Sébastien Hillaire (2016).
- Noche americana: Jensen y otros, *Night Rendering* (Universidad de Utah, 2000).
- Rayos: Kim y Lin, *Physically Based Animation and Rendering of Lightning* (UNC).
- Sacudida de cámara: Squirrel Eiserloh, *Juicing Your Cameras With Math* (GDC 2016).
- Bloom anamórfico: esquema de KinoStreak, de Keijiro Takahashi.
- Gotas en la lente: Shawn Hargreaves (MotoGP). Olas de Gerstner: GPU Gems, capítulo 1. Hash sin seno: Dave Hoskins (MIT).
