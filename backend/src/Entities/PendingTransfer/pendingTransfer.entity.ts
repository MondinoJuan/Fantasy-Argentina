import { Entity, ManyToOne, Property, Rel, Unique } from '@mikro-orm/core';
import { BaseEntity } from '../../shared/db/base.entity.js';
import { Tournament } from '../Tournament/tournament.entity.js';
import { Participant } from '../Participant/participant.entity.js';
import { Matchday } from '../Matchday/matchday.entity.js';
import { RealPlayer } from '../RealPlayer/realPlayer.entity.js';
import { Negotiation } from '../Negotiation/negotiation.entity.js';

@Entity()
@Unique({ properties: ['tournament', 'realPlayer'] })
export class PendingTransfer extends BaseEntity {
  @ManyToOne(() => Tournament, { deleteRule: 'cascade' })
  tournament!: Rel<Tournament>;

  @ManyToOne(() => Matchday, { deleteRule: 'restrict' })
  matchday!: Rel<Matchday>;

  @ManyToOne(() => Participant, { deleteRule: 'cascade' })
  buyer!: Rel<Participant>;

  @ManyToOne(() => Participant, { deleteRule: 'cascade' })
  seller!: Rel<Participant>;

  @ManyToOne(() => RealPlayer, { deleteRule: 'restrict' })
  realPlayer!: Rel<RealPlayer>;

  @ManyToOne(() => Negotiation, { nullable: true, deleteRule: 'restrict' })
  negotiation?: Rel<Negotiation> | null;

  @Property({ type: 'double' })
  amount!: number;
}
