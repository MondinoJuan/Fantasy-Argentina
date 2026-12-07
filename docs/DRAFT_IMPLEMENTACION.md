# Modalidad Draft — estado de implementación

Especificación funcional: documento "Modalidad Draft — decisiones" (claude.ai) y resumen en `Reglas.md`.
Este archivo registra qué está hecho y qué falta, para retomar en otra sesión.

## Decisiones técnicas tomadas al implementar

- "Cotización media" para completar automáticamente = tercio central de las cotizaciones de los jugadores libres de la liga (si no alcanza, se amplía a todos los libres).
- Turno de 90 s siempre, aunque el participante esté desconectado (no se saltea antes de tiempo).
- Ronda de recuperación: en el orden sorteado, cada participante con faltantes elige todos los que le faltan, uno por turno de 90 s. Si vence un turno de recuperación, sus faltantes se completan automáticamente al final.
- Tiempo real con SSE leído por `fetch` (el header `Authorization` se conserva; `EventSource` no permite headers). Presencia en memoria: supone **una sola instancia** del backend.
- Al reiniciar el backend, los drafts en curso reciben un turno nuevo de 90 s (no se saltean turnos por el tiempo caído).

## Estado

- [x] Migración 10 y entidades (`Tournament.mode`, `draftOrder`, `draftPickDeadline`; `Participant.readyAt`; tabla `draft_pick`; estado `drafting`)
- [x] Dominio puro (`shared/domain/draft.ts`): serpentina, turno actual, recuperación, mejor formación
- [x] Servicio de draft: listo, arranque, elección, turno vencido, fin (formación, mercado, `playingSince`, cláusulas)
- [x] SSE y presencia; exclusión del timeout y del límite de pedidos
- [x] Rutas y reglas en `game-access`
- [x] Filtros del cierre automático (`drafting` excluido)
- [x] Bloqueos: ingreso, organizador y edición de plantel durante el draft
- [x] Tests backend
- [x] Frontend: switch de modalidad, sala con "Listo", pantalla de draft, organizador con modalidad de transferencias
- [x] Documentación de reglas (`Reglas.md`, `README.md`, `comandos.txt`)

## Dónde está cada cosa (backend)

- `backend/migrations/20261118_10_draft_mode.sql` — aplicar después de la 09.
- `src/shared/domain/draft.ts` — reglas puras: serpentina, turno actual, recuperación, faltantes, cotización media, mejor formación, formaciones posibles.
- `src/shared/services/draft.service.ts` — presencia SSE, estado público, "Listo", `beginDraft` (lo llama `startTournament`), `makePick`, `expireDraftTurn`, `finishDraft`, ticker de 2 s (`startDraftTicker` en `app.ts`).
- `src/Entities/Tournament/draft.controler.ts` + rutas en `tournament.routes.ts`:
  - `GET /api/tournaments/:id/draft` — estado completo.
  - `GET /api/tournaments/:id/draft-stream` — SSE (`event: state`, ping cada 20 s). Sin timeout ni límite por IP.
  - `POST /api/tournaments/:id/ready` `{ ready: boolean }`.
  - `POST /api/tournaments/:id/draft-pick` `{ realPlayerId }`.
  - Crear torneo acepta `mode: 'standard' | 'draft'`.
- `PLAYING_DRAW_STATES` (`completed`, `legacy`) reemplaza los filtros `!= 'waiting'` en cierre, puntos, captura de alineaciones, programación y bonos.
- Bloqueos: `assertOrganizer` (organizador durante `drafting`), `assertRegistrationOpen` y `setupParticipantAfterJoin` (ingreso tardío), `saveSquad` (edición de plantel durante `drafting`).
- Tests: `backend/test/draft.test.mjs`.

## Dónde está cada cosa (frontend)

- `components/draft-room/` — sala con "Listo" y pantalla de draft. Lee el stream con `fetch` y se reconecta solo cada 3 s. Catálogo (jugadores, equipos, cotizaciones) descargado una vez; búsqueda y filtros en el navegador (máximo 60 resultados).
- `pages/inside-tournament` — si `tournament.mode === 'draft'` y el estado es `waiting` o `drafting`, muestra `app-draft-room` en lugar de la sala normal. Al terminar recarga el torneo. "Administrar torneo" se oculta durante `drafting`; el formulario del organizador suma la modalidad de transferencias antes del arranque.
- `pages/landing-page` — switch "Modalidad draft" al crear (`mode: 'draft' | 'standard'`).
- `servicios/api.service.ts` — `getDraftState`, `setDraftReady`, `draftPick`, `draftStreamUrl`.

## Correcciones posteriores a la revisión

- Durante `drafting` se bloquean venta rápida, negociaciones, pujas, cláusulas y blindajes (`assertNotDrafting` en `gameCommands.service.ts`): los jugadores elegidos gratis no pueden convertirse en dinero antes del fin del draft.
- Si el creador se retira durante el draft, la organización pasa al siguiente participante del orden (delegar está bloqueado en esa etapa). Si era su turno, vence en el acto y el ticker lo saltea en segundos.
- El frontend marca el torneo como `drafting` al arrancar, así se oculta "Administrar torneo" sin recargar.

## Pendiente / a verificar

- Probar en navegador real contra MySQL con 2-3 usuarios (no se pudo en esta sesión): stream SSE detrás del proxy de Railway, reconexión, cuenta regresiva.
- `GET /api/tournaments/:id/draft` existe para depurar o como alternativa sin stream; el frontend no lo usa.
- Presencia en memoria: con más de una instancia del backend, los "Listo"/"en línea" no se comparten (habría que moverla a la base o a Redis).
- La sala normal (`!isDraft`) no cambió.
