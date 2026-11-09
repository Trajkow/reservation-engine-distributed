import {Injectable} from '@nestjs/common';
import type {catalog} from '@rd/proto';
import {TenantTx} from '@rd/service-kit';
import type {Tx} from '../prisma.js';
import {sortIntervals} from './schedule.util.js';
import {fromTimeOfDay, toTimeOfDay} from './time-of-day.js';
import {assertNoOverlap, parseInput, scheduleSchema} from './validation.js';

@Injectable()
export class ScheduleService {
  constructor(private readonly tenant: TenantTx<Tx>) {}

  get(providerId: string): Promise<catalog.Schedule> {
    return this.tenant.run(providerId, async (tx) => {
      const rows = await tx.providerSchedule.findMany();
      return {
        intervals: sortIntervals(
          rows.map((r) => ({dayOfWeek: r.dayOfWeek, start: fromTimeOfDay(r.startTime), end: fromTimeOfDay(r.endTime)})),
        ),
      };
    });
  }

  async replace(providerId: string, intervals: catalog.ScheduleInterval[]): Promise<catalog.Schedule> {
    const schedule = parseInput(
      scheduleSchema,
      intervals.map((i) => ({dayOfWeek: i.dayOfWeek, start: i.start, end: i.end})),
    );
    assertNoOverlap(schedule);
    await this.tenant.run(providerId, async (tx) => {
      await tx.providerSchedule.deleteMany({});
      if (schedule.length) {
        await tx.providerSchedule.createMany({
          data: schedule.map((i) => ({
            providerId,
            dayOfWeek: i.dayOfWeek,
            startTime: toTimeOfDay(i.start),
            endTime: toTimeOfDay(i.end),
          })),
        });
      }
    });
    return this.get(providerId);
  }
}
