# 🕒 Instructivo y Guía de Uso — Sección Actividad por Subreddit (Vista Diaria y Calendario)

Esta guía detalla el funcionamiento del menú **`🕒 Actividad ▾`** en la barra de navegación superior, que permite analizar el ritmo de uno o varios subreddits en **Hora Argentina (ART UTC-3)** desde dos perspectivas complementarias sobre la misma muestra filtrada:

1. **`🕒 Vista diaria`:** distribución semanal y horaria (`Lunes` a `Domingo` × `00:00` a `23:59`) en dos matrices `7×24` apiladas para detectar bandas pico y valle.
2. **`📅 Vista por calendario`:** evolución histórica día por día sobre fechas naturales (`YYYY-MM-DD`) en formato calendario mensual o almanaque anual de 12 meses.

---

## 1. Arquitectura en Memoria y Criterio de Contabilización

Durante la indexación inicial del archivo `perfiles_usuarios.json` en `loadData()`, el visor puebla en la misma pasada dos índices complementarios por cada comunidad:

- **Índice semanal (`activityBySub`):** dos vectores compactos `Uint32Array(168)` (`7 días × 24 horas`, **~1,3 KB por subreddit**).
- **Índice por fecha natural (`dailyActivityBySub` y `dailyActivityTotals`):** diccionarios `YYYY-MM-DD → { posts, comments, total }` con caché de strings por día entero ART, ocupando pocos cientos de KB incluso al cargar varios años de actividad y resolviendo consultas con o sin filtro de fechas en menos de `1 ms`.
- **Cuentas `[deleted]` incluidas:** las publicaciones y comentarios cuyos autores eliminaron su cuenta posteriormente (`[deleted]` / `es_anonimo: true`) **sí se contabilizan**, ya que forman parte del tráfico humano real ocurrido en el subreddit.
- **Bots utilitarios excluidos:** se excluyen de forma fija las cuentas automatizadas conocidas (`AutoModerator`, `Robo-TINA`, `CanillitaBot` y `empleadoEstatalBot`) para evitar que respuestas automáticas instantáneas distorsionen los valles.
- **Zona horaria fija (`ART UTC-3`):** todas las marcas `created_utc` se proyectan a Hora Oficial Argentina (`UTC-3`) mediante aritmética entera pura, sin depender de la configuración regional del sistema operativo.

---

## 2. Barra de Filtros Híbrida y Sincronización con el Feed

La sección utiliza un modelo **híbrido** que combina comodidad inicial con libertad de exploración:

1. **Herencia desde `⚙️ Armar Feed`:** cada vez que presionás **`▶ Generar Feed`** en el configurador del Feed, `🕒 Actividad` adopta inicialmente las comunidades y el rango de fechas elegidos.
2. **Controles propios e independientes:** cualquier ajuste que realices dentro de `🕒 Actividad` actualiza únicamente los mapas de calor sin alterar el listado de tarjetas del Feed:
   - **`Comunidades:`** desplegable *multiple-choice* con botones rápidos **`Todas`** y **`Ninguna`**, más el volumen total de actividades junto a cada `r/comunidad`.
   - **`Desde:` / `Hasta:` + `✕ Limpiar fechas`:** filtra al vuelo evaluando el `created_utc` propio de cada publicación y el `created_utc` propio de cada comentario (incluso si el post padre fue creado antes de `Desde`). Si se ingresan fechas invertidas (`Desde > Hasta`), el motor las reordena automáticamente.
   - **`↺ Sincronizar con Feed`:** restaura en cualquier momento las comunidades y fechas configuradas en el Feed activo.
   - **`123 Mostrar valores`:** muestra u oculta conteos abreviados (`42`, `1.3k`, `19k`, `1.5M`) dentro de las celdas con actividad, guardando la preferencia en `localStorage`.
3. **Barra resumen de alcance (KPIs):** exhibe las comunidades seleccionadas, la ventana temporal activa, el total de publicaciones (`📝`), el total de comentarios (`💬`) y la relación **`⚖️ Coms / Post`**.

---

## 3. Lectura de los Dos Mapas de Calor (`Publicaciones` y `Comentarios`)

Los dos bloques se presentan **apilados verticalmente** con las **24 columnas horarias (`00`..`23`) alineadas** para comparar en línea recta vertical la creación de hilos frente a la conversación en comentarios:

- **📝 Publicaciones (bloque superior):** emplea el acento cromático de posts (`--post-accent`) adaptado al estilo visual y modo claro/oscuro elegidos en **`🎨 Apariencia ▾`**.
- **💬 Comentarios (bloque inferior):** emplea el acento cromático de comentarios (`--comment-accent`).
- **Totales marginales en bordes:**
  - **Columna derecha (`Σ Día`):** suma total de cada día de la semana (`Lun` a `Dom`), destacando el día de mayor actividad.
  - **Fila inferior (`Σ Hora`):** suma acumulada semanal en cada hora (`00` a `23`), más el total general en la esquina inferior derecha.

---

## 4. Detección de Bandas Más Activas y Menos Activas + Escala Relativa

### 4.1 Píldoras de Bandas en Cabecera
Cada tarjeta calcula automáticamente cuatro indicadores clave sobre su matriz:

| Indicador | Definición | Lectura |
| :--- | :--- | :--- |
| **🔥 Franja 3h más activa** | Ventana circular continua de 3 horas (`h, h+1, h+2`, contemplando cruces de medianoche como `23:00–02:00h`) con mayor volumen acumulado semanal. | Sus 3 columnas horarias también se resaltan en el encabezado (`00..23`) y en la fila `Σ Hora`. |
| **🌙 Franja 3h menos activa** | Ventana circular continua de 3 horas con menor volumen acumulado semanal. | Sus encabezados horarios se señalan con subrayado punteado tenue. |
| **⬆️ Celda pico** | Franja puntual `(Día + Hora)` con el conteo más alto de las 168 celdas. | Se remarca en la grilla con un borde interno de alto contraste. |
| **⬇️ Valle / Cobertura** | Si las 168 celdas registran actividad `> 0`, informa la celda mínima puntual; si hay celdas vacías, indica cuántas franjas quedaron en `0` y cuál fue la menor celda con actividad `> 0`. | Distingue entre ausencia total de eventos y horas de bajo tráfico. |

### 4.2 Escala Relativa de Intensidad (`0` + `1..4`)
En comunidades activas es habitual que las 168 horas de la semana tengan conteos mayores a cero. Para evitar que toda la matriz se pinte con tonos saturados:

- **Nivel `0` (`hm-lvl-0`):** reservado **exclusivamente** para celdas con valor **`0` exacto**.
- **Niveles `1` a `4`:** escalados de forma relativa entre el **mínimo positivo (`> 0`)** y el **máximo** (`ratio = (valor - minPositivo) / (maximo - minPositivo)`), garantizando contraste visual claro entre los valles reales (nivel `1`) y los picos horarios (nivel `4`).

### 4.3 Inspección Detallada por Celda
Al pasar el cursor sobre cualquier celda `(Día, Hora)` o celda de totales marginales (`Σ Día`, `Σ Hora`), tanto el tooltip nativo como el lector inferior de la tarjeta muestran la cantidad exacta, el porcentaje sobre el total del bloque y el múltiplo respecto al promedio horario semanal (`total / 168`).

---

## 5. Vista por Calendario (`📅 Vista por calendario`)

Al seleccionar **`📅 Vista por calendario`** en el menú **`🕒 Actividad ▾`**, la columna central presenta el mapa de calor por fecha natural compartiendo exactamente los mismos filtros de **Comunidades**, **Desde / Hasta**, **`↺ Sincronizar con Feed`** y **`123 Mostrar valores`**:

### 5.1 Adaptación Automática entre `< 1 Año` y `≥ 1 Año`
- **Muestras de menos de un año (`< 365` días calendario):** dibuja tarjetas mensuales grandes en la columna central tituladas **`Mes Año`** (por ejemplo `Enero 2026`, `Febrero 2026`) en orden cronológico natural, con encabezados de columna **`Lun` a `Dom`** y cuadrados limpios de actividad estilo GitHub.
- **Muestras de un año o más (`≥ 365` días calendario):** agrupa por bloques anuales titulados **`Año`** (por ejemplo `2024`, `2025`, `2026`), dibujando siempre los **12 mini-meses (`Enero` a `Diciembre`)** con encabezados **`Lu` a `Do`** para conservar la silueta reconocible de almanaque anual. Las fechas fuera del período disponible o filtrado se atenúan con borde punteado para distinguirlas de los días con `0` actividad dentro del rango.

### 5.2 Toggles de `📝 Publicaciones` y `💬 Comentarios` + Escala Única
- **Dos toggles independientes (formato `posts`, `comentarios` o `posts/comentarios`):** si está activo solo **`📝 Publicaciones`** muestra el conteo de posts (ej. `150`, con `--post-accent`); si está activo solo **`💬 Comentarios`** muestra el de comentarios (ej. `1000`, con `--comment-accent`); y cuando están **ambos activos** muestra ambos valores separados por barra sin sumarlos (ej. **`150/1000`** en celdas con `123 Mostrar valores`, encabezados de mes/año, píldoras e inspección al pasar el cursor). Si intentás apagar el único toggle activo, el control permuta automáticamente al otro para evitar un calendario sin métrica seleccionada.
- **Escala relativa global del período:** los niveles `1` a `4` se calculan sobre `min(>0)..max` de **todo el rango filtrado visible**, permitiendo comparar qué meses o años tuvieron mayor intensidad relativa, junto con cuatro indicadores resumen (**🔥 Día pico**, **📅 Días con actividad**, **📊 Promedio diario** y **⬇️ Días sin actividad / Día valle**) y desglose completo en el tooltip al pasar el cursor.
