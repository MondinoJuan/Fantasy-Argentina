# Modalidad Draft

## Estado de esta propuesta

En la documentación vigente y en el código revisado no aparece definida ni implementada una modalidad draft. El torneo actual utiliza sala de espera y, al arrancar, asigna planteles iniciales mediante sorteo equilibrado por notas deportivas.

Este documento describe cómo podría funcionar el modo draft como alternativa seleccionable al crear un torneo. Las reglas generales del juego que ya están acordadas se consideran compartidas. Las reglas específicas del draft que no constan en el proyecto se presentan como propuesta y se marcan para confirmar antes de implementarlas.

## Objetivo

Permitir que los participantes armen sus planteles iniciales eligiendo jugadores reales por turnos. La opción se selecciona al crear el torneo:

- **Draft desactivado:** se juega con el flujo normal, incluido el sorteo equilibrado al iniciar.
- **Draft activado:** el torneo comienza con una etapa de selección por turnos; no se hace el sorteo aleatorio de planteles.

La modalidad se fija al crear el torneo y no puede cambiarse una vez que comienza el draft o se asignan jugadores.

## Reglas generales que se mantienen

Salvo que el organizador elija el modo draft, el resto de las reglas del torneo continúa igual:

- El plantel puede tener hasta 11 titulares y 5 suplentes.
- El plantel inicial contiene once jugadores y usa la formación 4-4-2: un arquero, cuatro defensores, cuatro mediocampistas y dos delanteros.
- El mercado de cada fecha ofrece tres jugadores por participante.
- Capitán, penalización por puesto, puntuación histórica, premios, economía, pujas, transferencias, cláusulas y cierre automático mantienen las reglas del torneo normal.
- Un jugador solo puede pertenecer a un participante o estar publicado una vez en el mercado abierto de ese torneo.

El draft solo reemplaza la asignación inicial aleatoria. No es una subasta y no consume el presupuesto del juego, salvo que en una definición posterior se acuerde expresamente lo contrario.

## Flujo propuesto

### 1. Creación y sala de espera

El creador configura el torneo como de costumbre y activa o desactiva la opción **Modalidad draft**. Los amigos se incorporan a la sala de espera mediante el código o enlace. Antes de iniciar la selección todavía no hay planteles ni mercado inicial.

La pantalla de la sala informa si el torneo tendrá draft. Si está activado, muestra a los participantes inscriptos y el requisito de que el organizador inicie la selección.

### 2. Preparación del draft

Cuando el creador pulsa **Iniciar draft**, el servidor:

1. Verifica que el torneo siga en sala de espera y que la persona esté autorizada para iniciarlo.
2. Fija la lista de participantes activos que tomarán parte.
3. Sortea un orden inicial entre ellos.
4. Calcula cuántas selecciones necesita cada participante para completar el plantel inicial.
5. Abre la selección con un conjunto de jugadores elegibles de la liga.

La operación debe ser única e idempotente: repetir el pedido o recibirlo simultáneamente no puede volver a sortear el orden ni duplicar selecciones.

### 3. Selección por turnos

Los participantes eligen futbolistas de a uno. Al confirmar una elección, ese jugador queda reservado para el participante dentro del torneo y deja de estar disponible para los demás.

**Orden recomendado: serpiente.** En una ronda se sigue el orden sorteado y en la siguiente se invierte. Por ejemplo, con cuatro participantes: `A-B-C-D / D-C-B-A / A-B-C-D`. Esto compensa la ventaja de elegir primero en cada ronda.

**Plantel inicial recomendado:** cada participante selecciona once jugadores y debe completar la formación 4-4-2, con un jugador de cada puesto requerido. Los suplentes se incorporan luego mediante el mercado o transferencias, como en el modo normal.

La interfaz muestra el turno actual, el tiempo restante si se configura un reloj, las elecciones ya realizadas y los puestos que todavía necesita completar cada equipo. No revela acciones de selección no confirmadas.

### 4. Fin del draft e inicio del torneo

Cuando todas las personas completan sus once selecciones, el servidor valida planteles y propiedad, registra la alineación inicial y marca el torneo como iniciado. A partir de ese momento se habilitan el mercado y las funciones habituales.

La generación del primer mercado ocurre después de terminar el draft y excluye a todos los jugadores elegidos. El sorteo de calidad del modo normal no se ejecuta en esta modalidad.

## Jugadores elegibles y posiciones

El conjunto seleccionable se obtiene del catálogo local de la liga. Un jugador elegido por alguien deja de estar disponible inmediatamente para el resto del draft. También se excluyen jugadores que ya estén comprometidos en otro lugar incompatible dentro del torneo.

Para preservar la formación inicial, cada selección debería ocupar un cupo requerido por el plantel. Una vez completo un puesto, no se ofrecen más elecciones para ese puesto en el once inicial. La clasificación de puestos debe usar la posición deportiva guardada para el jugador; los jugadores con posición desconocida o no admitida no deberían ocupar un cupo requerido.

La lista y la disponibilidad deben validarse en el servidor. La interfaz no es autoridad para decidir si un jugador está libre.

## Participantes que llegan tarde

El comportamiento del ingreso tardío en un torneo draft no está definido en las decisiones existentes. Como propuesta compatible con la regla actual, quien se incorpora después de que el draft terminó recibe once jugadores aleatorios libres que completen la formación requerida, sin modificar los equipos existentes ni repetir selecciones.

Alternativamente se puede organizar un draft corto solo para esa persona, pero eso le permitiría elegir después de conocer el estado de los demás planteles y podría darle ventaja. Si se elige esta opción, habría que fijar límites de elegibilidad y evitar jugadores del mercado abierto.

En ambos casos, se mantiene la regla de no reingresar al mismo torneo después de retirarse para recibir otro plantel.

## Abandono, ausencia y fallos

Estas reglas requieren una decisión explícita antes del desarrollo:

- **Tiempo por elección:** definir si hay un límite y su duración.
- **Vencimiento del turno:** definir si se elige automáticamente un jugador elegible o si el turno pasa al siguiente.
- **Participante desconectado:** conservar su turno hasta el vencimiento; el servidor debe controlar el reloj, no el navegador.
- **Retiro durante el draft:** definir si se permite. La opción más simple es impedirlo hasta cerrar el draft o retirar al participante y recalcular el orden sin reiniciar las elecciones ya hechas.
- **Abandono de la página:** no debe perder las selecciones confirmadas; al regresar se restaura el estado desde el servidor.
- **Error al guardar:** la selección no se considera hecha hasta que el servidor la confirme; el turno no avanza ante un fallo.
- **Falta de jugadores:** si el pool no permite completar todos los puestos, no se debe iniciar el draft. El servidor informa qué posiciones no tienen suficientes jugadores.

## Estado que debería persistirse

Para permitir pausas, reconexiones y recuperación ante reinicios, el draft necesita persistencia propia en la base de datos. Como mínimo:

- modalidad del torneo y estado del draft;
- orden sorteado y versión de la secuencia de turnos;
- ronda y participante del turno actual;
- hora de inicio y, si hay reloj, vencimiento del turno;
- selecciones confirmadas con participante, jugador, orden y fecha;
- registro de participantes considerados al iniciar;
- historial suficiente para auditar cambios y resolver reintentos.

El servidor debe serializar las selecciones concurrentes. Si dos participantes intentan elegir el mismo jugador, solo una operación puede confirmarse; la otra recibe una respuesta clara y conserva su turno.

## Reglas recomendadas resumidas

Para contar con una primera versión simple y consistente, se recomienda:

1. Selector de modo al crear el torneo: normal o draft.
2. Draft de once selecciones por participante, con formación 4-4-2.
3. Orden aleatorio inicial y rondas serpiente.
4. Sin dinero ni pujas durante el draft.
5. Turno y elecciones persistidos en el servidor; selección atómica y jugador único por torneo.
6. Al completar todos los equipos, iniciar el torneo y publicar el mercado normal de tres jugadores por participante.
7. Incorporaciones posteriores con once jugadores libres aleatorios, manteniendo la regla ya usada por la modalidad normal.

Los puntos 2–7 son una propuesta de diseño para cerrar la definición; no deben tratarse como decisiones ya confirmadas por el usuario ni como funcionalidades existentes.

## Decisiones pendientes para aprobar la especificación

1. ¿El draft asigna solo once titulares, o también se eligen suplentes? La propuesta dice once.
2. ¿Se confirma el orden serpiente para todas las rondas?
3. ¿Cada elección tiene límite de tiempo? Si sí, ¿cuánto?
4. Si vence el tiempo, ¿se asigna automáticamente un jugador elegible o se salta el turno?
5. ¿Se permite iniciar el draft con cualquier cantidad de participantes o se exige un mínimo/cupo completo?
6. ¿Cómo se integran los participantes que llegan después: once aleatorios libres o un draft tardío?
7. ¿Se permite que el organizador pause o cancele el draft? ¿Qué sucede con elecciones ya confirmadas?
8. ¿El organizador puede añadir o retirar participantes después de iniciado el draft? La recomendación es no alterar la lista fijada; las nuevas altas esperan al fin del draft.

## Diferencia con el modo normal

| Aspecto | Modo normal | Modo draft propuesto |
|---|---|---|
| Plantel inicial | Reparto conjunto equilibrado por notas guardadas | Elecciones manuales por turnos |
| Orden de asignación | Simultáneo, sin prioridad por inscripción | Orden sorteado; se propone serpiente |
| Control del participante | No elige los once iniciales | Elige sus once iniciales dentro de la formación |
| Mercado inicial | Se crea al completar el sorteo | Se crea al completar el draft |
| Resto de las reglas | Reglas generales del torneo | Las mismas reglas generales |

## Relación con la documentación vigente

- `Reglas.md` describe la sala de espera y el sorteo equilibrado del modo normal.
- `docs/SORTEO_Y_SALA_DE_ESPERA.md` define el arranque, el reparto por notas y los ingresos tardíos de ese modo.
- `Paso a paso.md` y `README.md` describen la implementación actual y sus requisitos operativos.

Al implementar draft, actualizar esos documentos para explicar que el sorteo equilibrado solo se ejecuta cuando el modo normal está seleccionado, y agregar las migraciones y estados de persistencia específicos del draft.
