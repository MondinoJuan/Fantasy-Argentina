# Fantasy Argentina

## Resumen

Fantasy Argentina es una aplicación web para organizar torneos privados de fútbol fantasy entre amigos. Cada persona administra un equipo virtual formado por futbolistas reales de una liga, compite por puntos en cada fecha y en una clasificación acumulada, y participa en un mercado común del torneo mediante pujas cerradas, negociaciones y compras por cláusula.

El proyecto incluye una interfaz web adaptable a pantallas pequeñas, una API propia, almacenamiento relacional y una integración con SportsApiPro. Los datos deportivos se sincronizan y persisten localmente para que las pantallas lean la base propia y para evitar llamadas innecesarias al proveedor.

## Propósito y conceptos principales

- **Usuario:** cuenta global con credenciales y perfil.
- **Torneo:** competencia privada vinculada a una liga, con reglas económicas y operativas propias.
- **Participante:** relación entre un usuario y un torneo. Su saldo, plantel y puntuación pertenecen a esa participación, por lo que una misma cuenta puede jugar torneos distintos con estados independientes.
- **Jugador real:** futbolista del catálogo deportivo sincronizado desde el proveedor.
- **Fecha y partido:** calendario real usado para programar alineaciones, obtener rendimientos y calcular puntos.
- **Mercado y puja:** oferta confidencial de un participante por un jugador disponible para todo el torneo.

## Experiencia de juego

### Crear y organizar un torneo

El creador elige nombre, liga, presupuesto inicial, días de espera para habilitar cláusulas, si se puede cambiar la alineación durante una fecha y si se pueden ejecutar cláusulas durante una fecha. También puede definir transferencias inmediatas o diferidas. Las opciones de organización incluyen cupo, fecha mínima de inicio, inscripción abierta o cerrada, delegación y eliminación del torneo, según los controles implementados.

Los amigos se unen con el código o enlace de invitación. Los torneos nuevos empiezan en una sala de espera. El creador decide cuándo arrancar; el inicio asigna equipos y habilita el mercado. Después del arranque pueden incorporarse nuevos participantes mientras la inscripción lo permita.

### Plantel y alineación

Cada participante puede tener hasta 16 jugadores: 11 titulares y 5 suplentes. El equipo inicial contiene solo once, uno por puesto de la formación 4-4-2: un arquero, cuatro defensores, cuatro mediocampistas y dos delanteros. Los suplentes se consiguen posteriormente.

El sorteo de inicio se realiza en conjunto y busca que los participantes tengan promedios parecidos de calidad, medida mediante la cotización de cada futbolista en la liga. No utiliza posiciones en el ranking. El equilibrio es aproximado y depende de las cotizaciones y la disponibilidad; no garantiza igualdad de resultados futuros. Quien entra después recibe once jugadores aleatorios que estén libres en ese torneo y no figuren en planteles ni mercados abiertos.

La alineación registra titulares, puestos, suplentes y capitán. Un jugador alineado fuera de su posición recibe una penalización de tres puntos. El capitán duplica su aporte después de esa penalización. La aplicación conserva revisiones y copias históricas para que los cambios posteriores no reescriban puntuaciones pasadas.

Si el torneo bloquea cambios durante una fecha, se utiliza la alineación guardada antes de que empiece la fecha. Si permite cambios, cada partido utiliza la alineación vigente antes de su propio inicio. La regla también define cómo se puntúan los partidos postergados recuperados más adelante.

### Mercado y economía

El mercado común se renueva con tres jugadores aleatorios por participante activo. Puede repetir jugadores dentro del torneo, pero cada aparición reduce la probabilidad de que vuelvan a salir; excluye los que ya están en un plantel o en otro mercado abierto. La disponibilidad puede impedir completar el tamaño previsto; en ese caso, el cierre debe fallar y conservar la integridad de la operación.

Las pujas son a sobre cerrado. Cada participante ve el importe de sus propias ofertas y la cantidad de ofertas por jugador, pero no los importes rivales ni quién las hizo. La oferta mínima corresponde al valor de mercado traducido a moneda del juego y se redondea hacia arriba cuando hace falta. La oferta reserva fondos: el dinero reservado forma parte del banco, pero no puede usarse en otra operación. Al adjudicar una puja, se cobra al ganador y se libera la reserva de los demás. En empate gana la oferta válida más antigua y luego el menor identificador; modificar el importe renueva la hora de la oferta.

Las negociaciones entre participantes permiten ofertas y contraofertas, con respuesta limitada a quien tiene el turno. La modalidad del torneo determina si una transferencia aceptada se hace inmediatamente o se reserva para liquidarse en el siguiente cierre permitido. La venta rápida paga el 70 % del valor de mercado, redondeado hacia abajo.

La cláusula inicial de un jugador se calcula como su valor traducido más 3.000.000. El propietario puede invertir para aumentarla; cada unidad invertida eleva la cláusula en dos. El aumento pertenece al jugador dentro de ese torneo y se conserva cuando cambia de dueño hasta que el nuevo dueño decida aumentarlo. El blindaje solo puede realizarlo el propietario. La cotización compartida por liga es independiente de la cláusula específica de cada torneo.

El sistema registra movimientos económicos como reservas, liberaciones, compras, ventas, premios y ajustes. El historial del participante y la propiedad del jugador permiten auditar operaciones y evitar posesión simultánea incompatible dentro del torneo.

### Puntajes, clasificación y premios

Las notas deportivas de los jugadores alimentan el desglose individual y los puntos de cada fecha. Hay una clasificación por fecha y otra acumulada. Una respuesta faltante del proveedor no se interpreta automáticamente como que el jugador no participó; un jugador que efectivamente no jugó aporta cero.

Los premios de la fecha dependen de la posición de esa fecha, no del total acumulado. La escala acordada es 1.000.000 para los puestos 1–3, 1.500.000 para 4–6, 2.000.000 para 7–9 y así sucesivamente, aumentando 500.000 por cada tramo de tres posiciones. Quienes empatan en puntos comparten la misma posición y reciben el mismo premio; se usan posiciones de competición (por ejemplo, 1, 2, 3, 3, 5).

### Cierre automático y partidos postergados

El backend programa el cierre cinco horas después del último inicio previsto de la fecha. No espera un aviso de finalización del proveedor. Si al consultar el estado un partido sigue en curso, conserva el cierre pendiente y lo reintenta cuatro horas después. El servidor debe estar ejecutándose y conectado a MySQL; los trabajos se persisten para poder retomarlos tras un reinicio.

El cierre cubre todos los torneos de la liga y procesa en este orden:

1. Sincroniza estados y rendimientos disponibles para los partidos finalizados.
2. Liquida pujas y reservas pendientes.
3. Calcula puntos, desglose y rankings de la fecha usando las alineaciones históricas.
4. Cierra los mercados liquidados y genera el mercado de la fecha siguiente.
5. Otorga premios según la posición de la fecha.

Los pasos económicos se confirman como una unidad para evitar pagos parciales y duplicados. Los partidos sin jugar o postergados quedan registrados como pendientes. En cierres posteriores se vuelve a comprobar su estado. Cuando se conoce su nuevo inicio, se programa la recuperación para cinco horas después de ese horario; si todavía está en curso, se reintenta cuatro horas después. La recuperación actualiza los ratings y recalcula la fecha sin pagar premios de nuevo; si a alguien le corresponde ahora un premio mayor, recibe solo la diferencia como bono y a nadie se le descuenta. Los torneos que ya habían cerrado no reciben un mercado retroactivo.

### Retiro

Un participante puede retirarse. El retiro libera jugadores y compromisos económicos futuros, cancela las ofertas correspondientes y conserva el historial de puntos, operaciones y alineaciones. No se permite reingresar al mismo torneo para obtener otro sorteo. Los participantes retirados no reciben premios futuros ni cuentan para calcular cuántos jugadores agregar al mercado. Conservan acceso de lectura al torneo y pueden quitarlo de su propia lista sin afectar a nadie más.

## Aplicación y arquitectura

### Frontend

- Angular 18, TypeScript, RxJS y Angular CDK.
- Aplicación de una sola página con rutas para acceso, registro, inicio, configuración de usuario, torneo, fixture, resumen de fecha y administración.
- Dentro del torneo secciones para inicio, equipo, mercado, liga y movimientos/historial, con navegación pensada para móvil.
- Incluye controles accesibles para diálogos y acciones; los movimientos de alineación pueden hacerse con selectores además de arrastrar.

### Backend

- Node.js, Express 5 y TypeScript.
- API REST bajo `/api`, organizada por dominios: autenticación, usuarios, torneos, participantes, planteles, jugadores y equipos reales, ligas y fechas, mercados, pujas, negociaciones, cláusulas, blindajes, transacciones, rendimientos y rankings.
- MikroORM 6 sobre MySQL.
- Servicios de dominio para economía, propiedad, sorteo inicial, historial de alineaciones, precios, gestión de torneos y automatización de cierres.

### Datos deportivos

SportsApiPro es el proveedor externo descrito por el proyecto. La integración del servidor consulta y sincroniza jugadores, equipos, competencias, fixtures, resultados y ratings. Las entidades sincronizadas se guardan en MySQL; la navegación habitual consulta esa copia local. Las acciones de sincronización y acceso directo al proveedor están reservadas al superadministrador. Los catálogos deportivos globales pueden consultarse ampliamente desde la base local, mientras que los datos de torneos y partidas se filtran según la pertenencia y los permisos.

## Seguridad y privacidad

La autenticación usa contraseñas con scrypt y tokens firmados. La API vuelve a comprobar la cuenta y su rol actual, aplica controles de acceso por usuario, torneo y propiedad, y mantiene operaciones económicas sensibles bajo acciones específicas del servidor. Los usuarios regulares no pueden editar por CRUD su saldo, puntuación o rol.

Las pujas rivales no exponen su importe; los fondos reservados y disponibles de otros participantes son privados. Las relaciones anidadas de usuarios no publican correo ni contraseña. El backend agrega cabeceras de seguridad y límites de solicitudes configurables. El frontend limpia cachés privadas al cambiar de sesión y separa los datos cacheados por usuario y torneo.

## Persistencia y migraciones

El esquema actual está representado por las entidades en `backend/src/Entities/`. Los archivos en `Formas Base de datos/`, incluido el modelo relacional TXT y los SQL de creación/reset, son material histórico y no deben usarse como esquema o migraciones actuales.

Las migraciones versionadas están en `backend/migrations/`. Las mejoras de historial, automatización, economía, precios, retiro, sala de espera y gestión de torneos requieren aplicar las migraciones correspondientes en orden y seguir sus precondiciones. Algunas migraciones requieren inspección previa de los datos. La documentación no afirma que se hayan aplicado a una base real. No se debe activar la sincronización automática del esquema en producción.

## Desarrollo local

Se necesita Node.js, pnpm para el backend, npm para el frontend y una base MySQL configurada. El backend toma su configuración de `backend/.env`; el ejemplo está en `backend/.env.example`. Entre las variables principales están `DATABASE_URL`, `AUTH_TOKEN_SECRET`, `PORT`, orígenes permitidos de CORS, claves del proveedor y opciones del scheduler. Los secretos deben permanecer fuera del control de versiones.

Comandos documentados:

```powershell
cd backend
pnpm install --frozen-lockfile
pnpm build
pnpm start:dev
```

En otra terminal:

```powershell
cd Frontend/Fantasy-Argentina
npm ci
npm start
```

El frontend de desarrollo utiliza `/api` con el proxy local. El scheduler automático forma parte del proceso del backend; en un despliegue que suspende el proceso, la ejecución no será puntual mientras el servicio esté detenido.

## Estado y límites conocidos

La documentación del repositorio describe las reglas y las funciones desarrolladas, pero también advierte sobre verificaciones operativas pendientes. Las pruebas de backend usan persistencia simulada y no sustituyen integración, concurrencia ni ejecución contra MySQL real. Las migraciones no se aplicaron a una base productiva durante las sesiones documentadas. La integración debe contrastarse con respuestas reales de SportsApiPro y la automatización debe verificarse en el entorno de despliegue.

La compilación integral del backend tuvo problemas de resolución de tipos o dependencias documentados en el repositorio. El build de desarrollo de Angular aparece como verificado en documentación anterior. Revisar `Paso a paso.md` y los documentos de `docs/` antes de considerar cualquier despliegue; son la referencia para el estado de implementación, las migraciones y las limitaciones detalladas.

## Documentación relacionada

- `README.md`: instalación y mapa documental.
- `Reglas.md`: reglamento funcional vigente.
- `Paso a paso.md`: estado técnico y correcciones implementadas.
- `docs/SORTEO_Y_SALA_DE_ESPERA.md`: inscripción, arranque y sorteo equilibrado.
- `docs/ECONOMIA_Y_PLANTELES.md`: propiedad, reservas y capacidad de plantel.
- `docs/CIERRE_AUTOMATICO.md`: jobs, orden del cierre y recuperación de postergados.
- `docs/ALINEACIONES_HISTORICAS.md`: cortes históricos y cálculo de puntos.
- `docs/SEGURIDAD.md`: permisos y privacidad.
- `docs/PRECIOS_EXPERIENCIA_Y_PRIVACIDAD.md`: cotizaciones, interfaz, retiro y filtros.
