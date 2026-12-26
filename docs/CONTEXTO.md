# Contexto del proyecto

## Qué queremos
Probar en cuatro locales que hoy no usan Joombo (Las Tablas, Valladolid, San Leopoldo y Chamberí)
una herramienta propia que haga lo mismo, para decidir si merece la pena contratar Joombo en ellos.

Joombo (joombo.co) es una plataforma para hoteles y restaurantes que consigue más reseñas en Google
motivando al equipo. Según su web pública:

1. Objetivo de reseñas semanal, visible para todo el equipo.
2. Cada empleado tiene su "tótem" (QR): el cliente lo escanea y deja una reseña de 5★, que se
   atribuye a ese empleado.
3. Ranking por empleado: reseñas, nota media y puntos.
4. Recompensas canjeables con puntos (café, cheque regalo, día libre…).

## Prioridad
Lo más importante es la **gestión de las reseñas**:

1. Ver las reseñas de Google de los cuatro locales en un panel, filtrar por local y nota, y
   responderlas (con respuesta sugerida que una persona revisa). **Hecho** (panel, noviembre 2026).
2. **Seguimiento y comparativa por local**: evolución de nota y volumen, ritmo de respuesta,
   pendientes y temas de las quejas. Desde el 18/11/2026 va por delante de la parte de empleados.
3. **QR por local y zona** que llevan a dejar la reseña y cuentan escaneos. Decidido el 23/12/2026 en
   lugar del QR por empleado (ver "Normas de Google").
4. Motivación del equipo: por definir, con métricas de calidad (nota del local, respuestas a tiempo,
   menos quejas), no con número de reseñas por persona.

## Ampliación al resto de locales
Decidido el 23/12/2026, en tres fases:
1. Los 6 locales con Joombo (Embajadores, Gabriel Lobo, Goya, Majadahonda, Malasaña y Pozuelo) entran en
   solo lectura (`locations.read_only`). Las fichas se descubren solas al sincronizar.
2. En 4–6 semanas, comparar y decidir si se deja Joombo. Mirar antes permanencia y preaviso del contrato.
   - Desde el 25/12/2026 Majadahonda, Malasaña, Pozuelo, Gabriel Lobo y Goya se pueden responder también desde el panel, para ponerse al día
     con las pendientes antiguas (`REPLY_HERE`). Joombo sigue contestando allí las nuevas: antes de publicar se comprueba en
     Google que la respuesta no haya cambiado.
3. Si se deja, local a local: activar respuestas y cambiar sus QR. Los accesos por local ya están hechos.

## Normas de Google
Consultadas el 23/12/2026 a través de resúmenes de buscador; falta leer la página original:
https://support.google.com/contributionpolicy/answer/7400114
- Prohibido pedir al personal un número determinado de reseñas.
- Según la prensa del sector (abril de 2026), tampoco se puede pedir que el cliente nombre a un empleado
  ni presionarle en el local.
- Prohibido ofrecer algo a cambio de una reseña o pedirla solo a los clientes contentos.

- API de Business Profile, "Content storage" (consultada el 25/12/2026 a través de un resumen del buscador; falta
  leer la página original): el contenido se guarda como máximo 30 días, en cantidad limitada, de forma segura y sin
  manipularlo ni agregarlo. El plazo está resuelto en `src/retention.js`. **Pendiente de preguntar a Google**: si las
  medias y comparativas propias cuentan como "agregar" y si guardar todas las reseñas es una "cantidad limitada".

## Reglas
- Funciones propias: no copiar el diseño, los textos, el nombre ni el código de Joombo.
- Nunca escribir ni guardar contraseñas en el repo ni en el chat. El login en Joombo lo hace la
  persona en su propio navegador.
- Google no indica desde qué QR llega una reseña: los escaneos se cuentan con certeza, la
  atribución de reseñas es aproximada y hay que decirlo así en la interfaz.
- Leer reseñas y responderlas requiere la API de Google Business Profile. **Ya la tenemos**
  (comprobado el 18/11/2026), del proyecto anterior de reseñas:
  - Proyecto de Google Cloud `juanchos-resenas`, en la cuenta de Google del equipo, que es la
    misma que gestiona las fichas de Business Profile.
  - APIs activadas: Google My Business API (la v4 privada, con la que se leen y responden reseñas),
    Account Management, Business Information, Notifications, Q&A y Performance. Tienen cuota real
    (p. ej. 600 peticiones/min), así que Google ya aprobó el acceso.
  - Credenciales: un cliente OAuth de tipo escritorio ("Desktop Juancho's Reseñas"). No hay claves
    de API ni cuentas de servicio. El secreto del cliente nunca va al repo.
  - Esa cuenta gestiona las 10 fichas verificadas, incluidas las cuatro del piloto: Las Tablas,
    Valladolid, Mercado San Leopoldo y Chamberí.
  - Ojo: Google marca el proyecto con "Revísalo y bórralo" porque lleva meses sin uso. **No
    borrarlo**: perderíamos el acceso aprobado.
  - **Conexión probada el 18/11/2026** con `scripts/prueba-google.ps1`: lee las reseñas de los
    cuatro locales. El JSON del cliente y el token se guardan en `%APPDATA%\resenas-doombo\`, nunca
    en el repo. Lo que se aprendió:
    - Cadena de llamadas: Account Management (`/v1/accounts`, una cuenta "Juancho's BBQ" con 10
      fichas) → Business Information (`/v1/{cuenta}/locations?readMask=name,title`) → My Business v4
      (`/v4/{cuenta}/{ficha}/reviews`, con nota media, total y reseñas con `reviewReply`).
    - Las reseñas en otro idioma llegan como "(Translated by Google) … (Original) …": hay que
      quedarse con el texto original.
    - Ficha y nota media de cada local: Valladolid `locations/5006375506636261585` (4,0);
      San Leopoldo `locations/3499382858896337193` (3,9); Chamberí `locations/8173102675125879325`
      (4,5); Las Tablas `locations/1937894466674942835` (4,6).
    - Varias reseñas recientes están sin responder en los cuatro locales.

## Siguiente paso
Recorrer Joombo con la sesión iniciada (en el navegador de la persona) y anotar en
`docs/estudio-joombo.md` cada pantalla: qué muestra, qué se puede hacer y qué flujo sigue.
Después, construir el MVP por el orden de prioridad de arriba.
