# Changelog

Todos los cambios relevantes de **Reddit Archiver & Feed Viewer** se documentan en este archivo en orden cronológico inverso, siguiendo el formato de [Keep a Changelog](https://keepachangelog.com/es-ES/1.1.0/).

---

## [1.5.0] — 2026-12-18

### Agregado
- **Renderizado en vivo de imágenes, GIFs de Giphy y emotes dentro de comentarios (`viewer/js/feed.js`, `viewer/js/post-modal.js`, `viewer/js/profile.js`, `viewer/styles/post-modal.css`):**
  - Detección automática en el **Árbol de Comentarios** y en la **Línea de Tiempo de Perfiles** de URLs directas de imagen (`preview.redd.it`, `external-preview.redd.it`, `i.redd.it`, `i.imgur.com`, `i.giphy.com`, `media*.giphy.com` y enlaces `.jpg/.jpeg/.png/.gif/.webp/.avif`) tanto en texto plano como en sintaxis Markdown (`![alt](url)` y `[texto](url)`), decodificando `&amp;` en URLs firmadas y excluyendo formatos de video (`.mp4`, `.gifv`, `format=mp4`).
  - Conversión automática de tokens nativos de Reddit `![gif|img](giphy|<ID>)`, `![gif|img](giphy|<ID>|<variante>)` y enlaces `giphy.com/gifs/(slug-)<ID>` a URLs directas en CDN (`https://i.giphy.com/media/<ID>/giphy.gif`), resolución de `![img](emote|...)` y `![img](<media_id>)` cruzados con `comment.media_urls` (incluyendo hidratación de `media_metadata` en datasets `--lite`), eliminación de tokens crudos del texto visible y prevención de duplicados frente a espejos `external-preview.redd.it/*.gif`.
  - Carga diferida (`loading="lazy"`, `decoding="async"`, `referrerpolicy="no-referrer"`), ajuste sin deformar relación de aspecto, tarjeta de fallback ante enlaces expirados/404 y respeto estricto del **Modo Offline Estricto** (placeholder informativo con actualización instantánea en pantalla al alternar `Offline: ON/OFF`).
- **Guía general en inglés (`README.en.md`):** nueva referencia internacional en inglés del flujo CLI en 4 etapas, visor web offline, suite de pruebas y mapa de documentación, enlazada desde `README.md`.

### Cambiado
- **Arquitectura modular del visor sin bundler (`viewer/js/*.js`, `viewer/styles/*.css`, `viewer/index.html`):**
  - Partición del frontend en **8 módulos JS** cohesivos (`core.js`, `shell.js`, `data-loader.js`, `omnibox.js`, `feed.js`, `post-modal.js`, `profile.js` e `init.js`) y **8 hojas de estilo CSS** por dominio (`base.css`, `shell.css`, `feed.css`, `profile.css`, `post-modal.css`, `activity.css`, `faq.css` y `themes.css`), manteniendo 100% compatibilidad directa con `file://` y HTTP sin dependencias externas y conservando intacto el contrato `window.RedditFeedViewerAPI`.
- **Pruebas automatizadas y documentación (`tests/helpers/viewer_test_utils.js`, `tests/test_viewer_dom.js`, `tests/test_activity_engine.js`, `tests/test_descargar_media.js`, `viewer/faq.js`, `Documentation/*`):**
  - Nuevo cargador modular `runViewerAppInSandbox()` y auditorías estáticas permanentes de IDs DOM, hojas CSS y contrato interno `state.*` / `fn.*`, más pruebas unitarias y de integración para imágenes, Giphy, emotes, hidratación `--lite` y Modo Offline Estricto.
  - Actualización de `README.md`, `Documentation/GUIA_FEED.md`, `Documentation/GUIA_PERFILES.md`, `Documentation/GUIA_MULTIMEDIA.md` y del modal contextual `❓ Ayuda` (`viewer/faq.js`).

### Corregido
- **Fallback retrocompatible de tokens Giphy en descarga CLI de comentarios (`descargar_media_comments.js`):** `extractUrlsFromComment()` convierte tokens nativos `![gif|img](giphy|<ID>...)` a `https://i.giphy.com/media/<ID>/giphy.gif` cuando el JSON de entrada no incluye `media_urls`, evitando descargas duplicadas en datasets actuales.

---

## [1.4.0] — 2026-12-11

### Agregado
- **Herramientas opcionales de descarga concurrente de multimedia (`descargar_media_post.js`, `descargar_media_comments.js`, `descargar_contenido.js`, `Documentation/GUIA_MULTIMEDIA.md`):**
  - **`descargar_media_post.js`:** descarga concurrente (`-c 3` por defecto, hasta `6` hilos) de imágenes individuales, galerías completas y videos `.mp4`, guardado de posts de texto en Markdown (`.md`), checkpoints automáticos cada 10 posts (`Ctrl+C` seguro) y generación de `master.json` + `resumen_descargas.json`.
  - **`descargar_media_comments.js`:** escaneo en streaming de `*_comentarios.json` para descargar imágenes y GIFs embebidos en comentarios (`-c 4` por defecto, hasta `8` hilos), checkpoints cada 20 comentarios y generación de `media_comments.json`.
  - **`descargar_contenido.js`:** alias retrocompatible hacia `descargar_media_post.js`.
  - Integración automática de `master.json` y `media_comments.json` durante la consolidación con `consolidar_perfiles.js`.
- **Nuevos criterios de ordenamiento en el Feed (`viewer/index.html`, `viewer/app.js`, `viewer/faq.js`, `Documentation/GUIA_FEED.md`, `tests/test_viewer_dom.js`):**
  - **`💬 Más comentados` (`comments_desc`):** prioriza publicaciones por cantidad de comentarios (usando los comentarios indexados en memoria con respaldo en `num_comments`), desempatando por score y fecha.
  - **`⚡ Más polémicos` (`controversial_desc`):** ordena por ratio de polémica `comentarios / (|score| + 1)` descendente, destacando hilos de alto debate respecto de su puntaje neto.
  - Sincronización bidireccional con `aria-pressed` entre los chips rápidos del Feed y el selector `Ordenar por` de `⚙️ Armar Feed`, ocultando la píldora flotante de fecha en modos no cronológicos.
- **Pruebas automatizadas y documentación (`tests/test_descargar_media.js`, `tests/fixtures/`, `tests/test_pipeline.js`, `tests/run_all_tests.js`, `README.md`, `viewer/faq.js`):**
  - Suite offline completa para `descargar_media_post.js`, `descargar_media_comments.js` y `descargar_contenido.js` con fixtures `mini_master.json` y `mini_media_comments.json` integrados en el test end-to-end de consolidación y en el selector `--changed`.
  - Actualización del flujo en 4 etapas en `README.md`, nueva guía `Documentation/GUIA_MULTIMEDIA.md` y Paso 3 (Opcional) incorporado al modal interactivo `❓ Cómo generar el JSON` (`viewer/faq.js`).

---

## [1.3.0] — 2026-12-02

### Agregado
- **Sección `🕒 Actividad ▾` con Vista Diaria y Vista por Calendario (`viewer/activity.js`, `viewer/index.html`, `viewer/app.js`, `viewer/styles.css`, `viewer/faq.js`, `Documentation/GUIA_ACTIVIDAD.md`, `tests/test_activity_engine.js`):**
  - **`🕒 Vista diaria`:** doble mapa de calor semanal `7 días × 24 horas` en **Hora Argentina (`ART UTC-3`)** apilado para *Publicaciones* y *Comentarios*, con pre-indexación compacta (`Uint32Array(168)` por comunidad), totales marginales (`Σ Día`, `Σ Hora`), escala relativa `min(>0)..max`, switch **`123 Mostrar valores`** persistente y detección automática de franjas circulares de 3 horas más/menos activas (excluyendo bots utilitarios conocidos y preservando cuentas `[deleted]`).
  - **`📅 Vista por calendario`:** mapa de calor histórico por fecha natural (`YYYY-MM-DD`) con adaptación automática entre tarjetas mensuales grandes (`Mes Año` cuando el período abarca `< 365` días) y bloques anuales de 12 mini-meses (`Año` cuando abarca `≥ 365` días), más toggles independientes de **`📝 Publicaciones`** y **`💬 Comentarios`** que exhiben ambos conteos separados por barra (`posts/comentarios`) cuando están activos simultáneamente.
  - **Barra de filtros híbrida:** hereda automáticamente las comunidades y fechas al generar el Feed, permite explorar libremente sin mutar el listado del Feed e incluye **`↺ Sincronizar con Feed`** y guía contextual en **`❓ Ayuda`**.
- **Cancelación limpia de carga de archivos JSON pesados (`viewer/app.js`, `viewer/index.html`, `viewer/styles.css`, `tests/test_viewer_dom.js`):**
  - Barra `<progress>` nativa y botón **`✕ Cancelar carga`** (también accionable con **`Esc`**) durante lectura en streaming (`>= 32 MB`), archivos medianos e indexación cooperativa en bloques.
  - Staging atómico en `loadData()` para descartar lecturas abortadas sin residuos en memoria y conservar intacto cualquier dataset previamente cargado.
- **Detección y visualización del rango de fechas disponible en el JSON (`viewer/app.js`, `viewer/index.html`, `viewer/styles.css`, `Documentation/GUIA_FEED.md`):**
  - Cálculo automático en `loadData()` del primer y último post o comentario en **ART (`UTC-3`)**, indicador **`📅 Disponible en JSON`** en los Pasos 1 y 2 de `Armar Feed`, cotas `min`/`max` en los selectores `Desde`/`Hasta` y limpieza automática de fechas previas fuera de rango al cambiar de dataset.
- **Suite ampliada de pruebas offline CLI y ejecución incremental `--changed` (`tests/`, `.github/workflows/ci.yml`):**
  - Nuevas suites offline sin red (`tests/test_buscar.js`, `tests/test_scrapear_comentarios.js`, `tests/helpers/`) y ampliación de `tests/test_pipeline.js` cubriendo flags CLI, bordes, reanudación y modo interactivo.
  - Modo `--changed` en `tests/run_all_tests.js` (y en PRs de GitHub Actions) con fallback seguro a corrida completa ante SHA nulo.
- **Documentación (`README.md`):** sección de apoyo al proyecto con enlace a `https://tecito.app/old_papaya_500`.

### Corregido
- **Diagnóstico de respuestas `HTTP 422` y soporte de `Retry-After` en `buscar.js`:** clasificación entre sobrecarga/timeout transitorio (reintentable) vs. errores permanentes de validación de parámetros, respeto del encabezado `Retry-After` y codificación `encodeURIComponent` del subreddit consultado.
- **Reanudación segura de checkpoints `.jsonl` en `scrapear_comentarios.js`:** verificación del último byte antes de abrir el descriptor *append-only* para insertar `\n` si una ejecución previa se interrumpió sin salto de línea final.

---

## [1.2.0] — 2026-11-26

### Agregado
- **Sistema de Ayuda Contextual / FAQ (`viewer/faq.js`, `viewer/index.html`, `viewer/app.js`, `viewer/styles.css`):**
  - Modal nativo `#faqDialog` (`closedby="any"` + fallback por coordenadas de puntero) con acordeones `<details>` no exclusivos, botón **`▾ Expandir todo` / `▴ Contraer todo`** sincronizado (`aria-expanded`), tablas responsivas, referencia documental y bloques de código CLI con botón **`📋 Copiar`** (con respaldo para `file://`).
  - Botón **`❓ Cómo generar el JSON`** en el Paso 1 de `Armar Feed` (`#feedBuilderFaqBtn`) con el instructivo completo en 3 etapas (`buscar.js`, `scrapear_comentarios.js`, `consolidar_perfiles.js` y `validar_json.js`).
  - Botón global **`❓ Ayuda`** en el header (`#headerHelpBtn`) que detecta la vista activa (`Feed` o `Perfil de Usuario`) y abre su guía correspondiente con reseteo automático de scroll.
- **Preservación de scroll y accesibilidad (`viewer/app.js`, `viewer/index.html`):**
  - Registro de posición vertical por vista (`savedScrollByView`) con restauración automática al presionar **`← Volver al Feed`** desde un perfil y reinicio al tope al abrir otro perfil o regenerar el Feed.
  - Atributo `aria-current="page"` dinámico en la pestaña activa del header.
- **Documentación detallada (`Documentation/`):**
  - `Documentation/GUIA_FEED.md`: guía completa de controles globales, Omnibox, `Armar Feed`, modo Offline y árboles de comentarios.
  - `Documentation/GUIA_PERFILES.md`: guía de la ficha de Perfil de Usuario, filtro *multiple-choice* por subreddit, KPIs y trazabilidad de respuestas.
- **Suite de pruebas automatizadas y GitHub Actions CI (`tests/`, `.github/workflows/ci.yml`):**
  - Runner unificado `node tests/run_all_tests.js` en Node.js puro (sintaxis `.js`, pipeline de consolidación con fixtures sintéticos, auditoría estática DOM de `app.js` + `faq.js`, flujos de Feed/Perfil/Omnibox y pruebas del modal FAQ).
  - Workflow `.github/workflows/ci.yml` con matriz **Node.js 20, 22 y 24** en `ubuntu-latest`.

### Cambiado
- **Saneamiento y tokens CSS/HTML (`viewer/styles.css`, `viewer/index.html`):**
  - Escala centralizada de capas (`--z-*`) y tokens semánticos en `light-dark(...)`.
  - Eliminación de estilos `style="..."` inline en `index.html` y remoción de clases/reglas CSS sin uso o duplicadas.

### Corregido
- **Header responsivo y alineación de `#visualMenuDropdown` (`viewer/styles.css`, `viewer/app.js`):**
  - Cambio de `.app-header` a altura flexible (`min-height: 60px; height: auto; flex-wrap: wrap`), `overflow-x: clip` en `body` y `scroll-padding-top: 76px` en `html`.
  - Alineación dinámica (`fitHeaderDropdownInViewport()`) y regla móvil (`left: 0; right: auto` en `<= 768px`) para evitar recorte horizontal de **`🎨 Apariencia ▾`** en viewports estrechos.
  - Orden de cascada de `@media` corregido y ocultamiento de `.toolbar-sep` en pantallas angostas (`<= 768px`).
- **Cierre inmediato del desplegable Omnibox tras `Enter` (`viewer/app.js`):**
  - Cancelación de `searchDebounceTimer` al confirmar búsqueda con `Enter`, `Escape` o al limpiar el campo, evitando que el listado se reabra sobre el chip de filtro.

---

## [1.1.0] — 2026-11-24

### Agregado
- **Historial reciente en el Omnibox (`viewer/app.js`, `viewer/styles.css`):** memoria en `localStorage` de los últimos 5 términos o usuarios buscados con botón **`Borrar historial`**.

### Cambiado
- **Scrapers paralelos como predeterminados (`buscar.js`, `scrapear_comentarios.js`):** motor concurrente hasta 20 hilos con particionado temporal (`--shard`), checkpoints incrementales `.jsonl`, reanudación (`--resume`) y modo `--lite`.
- **Limpieza de branding público** en el visor y `README.md`.

---

## [1.0.0] — 2026-11-23

### Agregado
- Publicación inicial de **Reddit Archiver & Offline Feed Viewer**: scripts CLI en Node.js puro (`buscar.js`, `scrapear_comentarios.js`, `consolidar_perfiles.js`, `validar_json.js`) y visor web offline (`viewer/index.html`, `viewer/app.js`, `viewer/styles.css`) con Feed centrado, vista de Perfil de Usuario, Omnibox, modo Offline Estricto, árboles de comentarios reconstruidos y 4 presets visuales con modo Claro/Oscuro.
