import { Entity, ManyToOne, Property, Rel, Unique } from '@mikro-orm/core';
import { BaseEntity } from '../../shared/db/base.entity.js';
import { Tournament } from '../Tournament/tournament.entity.js';
import { Participant } from '../Participant/participant.entity.js';
import { RealPlayer } from '../RealPlayer/realPlayer.entity.js';

/**
 * One consumed draft turn: a chosen player, a skipped (expired) turn, or an automatic completion. Public.
 * A player is not unique here: if a participant retires mid-draft their players become free again.
 * Exclusivity is guaranteed by PlayerOwnership, as everywhere else.
 */
@Entity()
@Unique({ properties: ['tournament', 'pickNumber'] })
export class DraftPick extends BaseEntity {
  @ManyToOne(() => Tournament, { nullable: false, deleteRule: 'cascade' })
  tournament!: Rel<Tournament>;

  @ManyToOne(() => Participant, { nullable: false, deleteRule: 'cascade' })
  participant!: Rel<Participant>;

  /** Null when the turn expired without a choice. */
  @ManyToOne(() => RealPlayer, { nullable: true, deleteRule: 'restrict' })
  realPlayer?: Rel<RealPlayer> | null;

  /** 1-based global turn number (serpentine, then recovery, then automatic completion). */
  @Property({ nullable: false })
  pickNumber!: number;

  @Property({ type: 'string', nullable: false })
  phase!: 'serpentine' | 'recovery' | 'auto';

  @Property({ nullable: false, default: false })
  skipped: boolean = false;

  @Property({ nullable: false })
  pickedAt: Date = new Date();
}
