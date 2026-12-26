# Reseñas de equipo (piloto)

Herramienta interna para gestionar las reseñas de Google de los locales y motivar al equipo a conseguirlas.

Locales del piloto: Las Tablas, Valladolid, San Leopoldo y Chamberí. Los otros 6, que usan Joombo, se ven
en **solo lectura**: se responden en Joombo y no tienen QR propios, para no pisarse. Las excepciones son
Majadahonda, Malasaña, Pozuelo, Gabriel Lobo y Goya, que también se pueden responder desde aquí (`REPLY_HERE` en `src/config.js`).

Prioridades:

1. Gestión de reseñas: las reseñas de Google de todos los locales en un panel, con filtros y respuestas.
2. QR por local y zona para conseguir más reseñas. No por empleado: ver "Normas de Google" en el contexto.
3. Motivación del equipo con métricas de calidad, sin cuotas ni premios por número de reseñas (por definir).
4. Comparativa entre locales para decidir si ampliar.

Estado: **panel de reseñas (prioridad 1) en marcha en local**. El contexto está en
[docs/CONTEXTO.md](docs/CONTEXTO.md) y el estudio de Joombo en [docs/estudio-joombo.md](docs/estudio-joombo.md).

## Panel de reseñas

Qué hace:

- Copia de Google las reseñas de todos los locales de la cuenta a una base de datos local (`data/resenas.db`).
- Una tarjeta por local con la nota, el total, las reseñas de los últimos 30 días y las que faltan por responder.
- Las reseñas antiguas que el cliente edita o vuelve a enviar se cuentan aparte ("Actualizadas este mes"), con un
  enlace para verlas. No suman como nuevas ni entran en las medias del mes.
- Lista con filtros por local, periodo, tipo (nuevas o actualizadas), estado (respondida o no), estrellas, con o sin texto y búsqueda,
  y exportación a CSV (se abre bien en Excel).
- Respuesta a cada reseña: escribirla a mano o pedir una **sugerencia a la IA** (Claude), guardarla como
  borrador y **publicarla en Google solo tras confirmarlo**. La IA nunca publica sola.
- Ajustes de respuesta por local: indicaciones para la IA, correo de contacto, palabras clave y firma.
- **Seguimiento** (pestaña de la cabecera): comparativa de los locales en los últimos 30 días
  (reseñas frente al mes anterior, media, 1–3★, % respondidas, tiempo de respuesta y pendientes), evolución
  mes a mes de cada local (reseñas, nota media y % respondidas) y análisis con IA de los temas de las
  reseñas negativas de un periodo, con sugerencias para el encargado y citas textuales.

- **Equipos**: resumen de un mes por local frente a su mes anterior, con una hoja imprimible para el equipo.
  Sin clasificación, cupos de reseñas ni nombres de empleados (lo prohíben las normas de Google).
- **Accesos**: `admin` crea usuarios de cuatro tipos: administrador, controlador (todo menos gestionar usuarios),
  encargado (sus locales; publica solo si se le permite) y solo lectura. Las contraseñas las genera el panel y se ven una vez.
  Los encargados y los de solo lectura también pueden usar la API con HTTP Basic (para programas).
- **Descargas** para Excel (CSV): las reseñas filtradas, la comparativa del periodo y la evolución mensual de
  todos los locales.
- **Códigos QR** por local y zona (mesas, barra, ticket…): llevan directo a dejar la reseña en Google y
  cuentan los escaneos. No se asocian a empleados ni guardan datos de quien escanea.
  Cada uno tiene su cartel listo para imprimir (mesa, barra o pared).

### Arrancarlo en este ordenador

Requisitos: Node.js 24 o superior.

1. Credenciales de Google en `%APPDATA%\resenas-doombo\`: el `client_secret.json` del cliente OAuth de
   escritorio del proyecto `juanchos-resenas`, y el `token.json`, que se crea solo la primera vez que
   ejecutas `scripts\prueba-google.ps1` e inicias sesión con la cuenta que gestiona las fichas.
2. Para las funciones con IA (sugerir respuesta y analizar quejas), una clave de Anthropic: crea el
   archivo `%APPDATA%\resenas-doombo\.env` con la línea `ANTHROPIC_API_KEY=tu-clave` (o define esa
   variable de entorno). No hace falta reiniciar el panel. Sin clave, todo lo demás funciona igual.
3. Instalar y arrancar:

   ```powershell
   npm install
   npm start
   ```

4. Abrir http://localhost:3000 y pulsar "Actualizar desde Google". La primera vez se puede hacer la
   copia completa con `npm run sync -- --full`.

Por defecto el servidor solo acepta conexiones desde el propio ordenador.

### Publicarlo en la nube (Railway)

El servicio se despliega desde `main` y guarda la base de datos en un disco montado en `/data`.

1. Ejecuta en tu ordenador `scripts\variables-nube.ps1`: te pide una contraseña para el panel y copia
   todas las variables al portapapeles, sin mostrarlas.
2. En Railway, servicio > **Variables** > **Raw Editor**: pega, guarda y despliega.

| Variable | Para qué |
|---|---|
| `HOST=0.0.0.0` | Aceptar conexiones de fuera. Exige `APP_PASSWORD`. |
| `APP_PASSWORD` | Contraseña del administrador, usuario `admin` (mínimo 12 caracteres). Al cambiarla se cierran todas las sesiones. |
| `DB_PATH=/data/resenas.db` | Base de datos en el disco persistente. |
| `SYNC_EVERY_HOURS=24` | Sincronización automática con Google. |
| `PUBLIC_URL` | Opcional: dirección que llevan los QR. En la nube: `https://opiniones.equipojuanchos.com`. |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REFRESH_TOKEN` | Acceso a las reseñas. |
| `ANTHROPIC_API_KEY` | Opcional: funciones con IA. |

La nube y tu ordenador tienen bases de datos distintas: las reseñas y respuestas coinciden porque vienen
de Google, pero los borradores, los ajustes por local, los análisis y el gasto de la IA son de cada una.

**Antes de imprimir los QR**, decide el dominio: el QR lleva impresa la dirección del panel. Si luego cambia
o se borra la base de datos de la nube, los QR impresos dejan de funcionar. Imprime siempre los de la nube.

### Cuánto tiempo se guarda el contenido de Google

[La norma de Google](https://developers.google.com/my-business/content/policies) no deja conservar más de
30 días lo que se descarga de su API. El plazo cuenta desde la última descarga, no desde la fecha de la reseña.

- Cada día se descargan las reseñas nuevas y cada 7 días **todas**, también las antiguas.
- Lo que lleve 29 días sin renovarse se borra solo. Lo que ya no está en Google se borra al renovar.
- Caducan: las reseñas, sus respuestas y la nota, el total, el nombre y el enlace de cada ficha. Sin el enlace,
  los QR no funcionan hasta que se renueve.
- No caducan: borradores, quién publicó cada respuesta, ajustes, usuarios, códigos QR y escaneos. Los borradores
  se guardan aparte (`review_own`) y vuelven a su reseña si esta se descarga otra vez.
- Fuera de este control quedan los CSV descargados y la base de datos de tu ordenador (`data/resenas.db`), que
  solo se limpia cuando se arranca el panel ahí.

Las pruebas (`npm test`) usan datos inventados y un Google simulado.

### Si Google deja de responder

El panel avisa arriba, a administradores y controladores, si pasa día y medio sin poder actualizar. Si dice que
Google ya no acepta el acceso:

1. En tu ordenador, ejecuta `scripts\prueba-google.ps1` e inicia sesión con la cuenta que gestiona las fichas.
2. Ejecuta `scripts\variables-nube.ps1` y, en Railway, servicio > **Variables**, cambia **solo** el valor de
   `GOOGLE_REFRESH_TOKEN`. No pegues el resto: cambiaría la contraseña del panel y quitaría `PUBLIC_URL`.
3. Despliega. El panel actualiza solo al arrancar y el aviso desaparece.

Las credenciales y la base de datos nunca se suben al repositorio (ver `.gitignore`).
