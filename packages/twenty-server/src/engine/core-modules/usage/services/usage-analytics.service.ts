/* @license Enterprise */

import { Injectable } from '@nestjs/common';

import { ClickHouseService } from 'src/database/clickHouse/clickHouse.service';
import { formatDateTimeForClickHouse } from 'src/database/clickHouse/clickHouse.util';
import { UsageOperationType } from 'src/engine/core-modules/usage/enums/usage-operation-type.enum';
import { UsageResourceType } from 'src/engine/core-modules/usage/enums/usage-resource-type.enum';
import { fillUsageTimeSeriesGaps } from 'src/engine/core-modules/usage/utils/fill-usage-time-series-gaps.util';
import { toDisplayCredits } from 'src/engine/core-modules/usage/utils/to-display-credits.util';
import { toDollars } from 'src/engine/core-modules/usage/utils/to-dollars.util';

export type UsageBreakdownItem = {
  key: string;
  label?: string;
  creditsUsed: number;
};

export type UsageTimeSeriesPoint = {
  date: string;
  creditsUsed: number;
};

export type UsageOperationTypeBreakdownItem = {
  operationType: string;
  applicationId: string | null;
  creditsUsed: number;
};

type BreakdownRowMicro = {
  key: string;
  creditsUsedMicro: number;
};

type TimeSeriesRowMicro = {
  date: string;
  creditsUsedMicro: number;
};

type OperationTypeBreakdownRowMicro = {
  operationType: string;
  applicationId: string;
  creditsUsedMicro: number;
};

type PeriodParams = {
  workspaceId: string;
  periodStart: Date;
  periodEnd: Date;
  operationTypes?: string[];
};

const ALLOWED_GROUP_BY_FIELDS = [
  'userWorkspaceId',
  'resourceId',
  'operationType',
  'resourceType',
  'resourceContext',
] as const;

type GroupByField = (typeof ALLOWED_GROUP_BY_FIELDS)[number];

const BREAKDOWN_QUERY_LIMIT = 50;

// The operation-type breakdown returns one row per (operation type,
// application) pair, so its cap scales with the enum to still leave room for
// BREAKDOWN_QUERY_LIMIT applications.
const OPERATION_TYPE_BREAKDOWN_QUERY_LIMIT =
  BREAKDOWN_QUERY_LIMIT * Object.keys(UsageOperationType).length;

@Injectable()
export class UsageAnalyticsService {
  constructor(private readonly clickHouseService: ClickHouseService) {}

  async getAdminAiUsageByWorkspace(params: {
    periodStart: Date;
    periodEnd: Date;
    useDollarMode?: boolean;
  }): Promise<UsageBreakdownItem[]> {
    const aiOperationTypes = ['AI_CHAT_TOKEN', 'AI_WORKFLOW_TOKEN'];

    const convert = params.useDollarMode ? toDollars : toDisplayCredits;

    const query = `
      SELECT
        workspaceId AS key,
        sum(creditsUsedMicro) AS creditsUsedMicro
      FROM usageEvent
      WHERE timestamp >= {periodStart:String}
        AND timestamp < {periodEnd:String}
        AND operationType IN ({operationTypes:Array(String)})
      GROUP BY workspaceId
      ORDER BY creditsUsedMicro DESC
      LIMIT ${BREAKDOWN_QUERY_LIMIT}
    `;

    const rows = await this.clickHouseService.select<BreakdownRowMicro>(query, {
      periodStart: formatDateTimeForClickHouse(params.periodStart),
      periodEnd: formatDateTimeForClickHouse(params.periodEnd),
      operationTypes: aiOperationTypes,
    });

    return rows.map((row) => ({
      key: row.key,
      creditsUsed: convert(row.creditsUsedMicro),
    }));
  }

  async getUsageByUser(params: PeriodParams): Promise<UsageBreakdownItem[]> {
    return this.queryBreakdown({
      ...params,
      groupByField: 'userWorkspaceId',
      extraWhere: "AND userWorkspaceId != ''",
    });
  }

  async getUsageByModel(params: PeriodParams): Promise<UsageBreakdownItem[]> {
    return this.queryBreakdown({
      ...params,
      groupByField: 'resourceContext',
      extraWhere: "AND resourceContext != ''",
    });
  }

  // The application is carried next to the operation type so app spend can be
  // reported per app: apps pick their operation type from a closed platform
  // enum, so unrelated apps otherwise merge into whichever one they picked.
  async getUsageByOperationType({
    workspaceId,
    periodStart,
    periodEnd,
    operationTypes,
    userWorkspaceId,
  }: PeriodParams & {
    userWorkspaceId?: string;
  }): Promise<UsageOperationTypeBreakdownItem[]> {
    const opTypeFilter =
      operationTypes && operationTypes.length > 0
        ? 'AND operationType IN ({operationTypes:Array(String)})'
        : '';

    const userWorkspaceFilter = userWorkspaceId
      ? 'AND userWorkspaceId = {userWorkspaceId:String}'
      : '';

    const query = `
      SELECT
        operationType,
        if(resourceType = {appResourceType:String}, resourceId, '') AS applicationId,
        sum(creditsUsedMicro) AS creditsUsedMicro
      FROM usageEvent
      WHERE workspaceId = {workspaceId:String}
        AND timestamp >= {periodStart:String}
        AND timestamp < {periodEnd:String}
        ${opTypeFilter}
        ${userWorkspaceFilter}
      GROUP BY operationType, applicationId
      ORDER BY creditsUsedMicro DESC
      LIMIT ${OPERATION_TYPE_BREAKDOWN_QUERY_LIMIT}
    `;

    const rows =
      await this.clickHouseService.select<OperationTypeBreakdownRowMicro>(
        query,
        {
          workspaceId,
          periodStart: formatDateTimeForClickHouse(periodStart),
          periodEnd: formatDateTimeForClickHouse(periodEnd),
          appResourceType: UsageResourceType.APP,
          ...(operationTypes && operationTypes.length > 0
            ? { operationTypes }
            : {}),
          ...(userWorkspaceId ? { userWorkspaceId } : {}),
        },
      );

    return rows.map((row) => ({
      operationType: row.operationType,
      applicationId: row.applicationId === '' ? null : row.applicationId,
      creditsUsed: row.creditsUsedMicro,
    }));
  }

  async getUsageByUserTimeSeries(
    params: PeriodParams & { userWorkspaceId: string },
  ): Promise<UsageTimeSeriesPoint[]> {
    return this.queryTimeSeries({
      ...params,
      extraWhere: 'AND userWorkspaceId = {userWorkspaceId:String}',
      extraParams: { userWorkspaceId: params.userWorkspaceId },
    });
  }

  async getUsageTimeSeries(
    params: PeriodParams,
  ): Promise<UsageTimeSeriesPoint[]> {
    return this.queryTimeSeries(params);
  }

  private async queryBreakdown({
    workspaceId,
    periodStart,
    periodEnd,
    groupByField,
    operationTypes,
    extraWhere = '',
    extraParams,
  }: PeriodParams & {
    groupByField: GroupByField;
    extraWhere?: string;
    extraParams?: Record<string, unknown>;
  }): Promise<UsageBreakdownItem[]> {
    if (
      !ALLOWED_GROUP_BY_FIELDS.includes(
        groupByField as (typeof ALLOWED_GROUP_BY_FIELDS)[number],
      )
    ) {
      throw new Error(`Invalid groupByField: ${groupByField}`);
    }

    const opTypeFilter =
      operationTypes && operationTypes.length > 0
        ? 'AND operationType IN ({operationTypes:Array(String)})'
        : '';

    const query = `
      SELECT
        ${groupByField} AS key,
        sum(creditsUsedMicro) AS creditsUsedMicro
      FROM usageEvent
      WHERE workspaceId = {workspaceId:String}
        AND timestamp >= {periodStart:String}
        AND timestamp < {periodEnd:String}
        ${opTypeFilter}
        ${extraWhere}
      GROUP BY ${groupByField}
      ORDER BY creditsUsedMicro DESC
      LIMIT ${BREAKDOWN_QUERY_LIMIT}
    `;

    const rows = await this.clickHouseService.select<BreakdownRowMicro>(query, {
      workspaceId,
      periodStart: formatDateTimeForClickHouse(periodStart),
      periodEnd: formatDateTimeForClickHouse(periodEnd),
      ...(operationTypes && operationTypes.length > 0
        ? { operationTypes }
        : {}),
      ...(extraParams ?? {}),
    });

    return rows.map((row) => ({
      key: row.key,
      creditsUsed: row.creditsUsedMicro,
    }));
  }

  private async queryTimeSeries({
    workspaceId,
    periodStart,
    periodEnd,
    operationTypes,
    extraWhere = '',
    extraParams,
  }: PeriodParams & {
    extraWhere?: string;
    extraParams?: Record<string, unknown>;
  }): Promise<UsageTimeSeriesPoint[]> {
    const opTypeFilter =
      operationTypes && operationTypes.length > 0
        ? 'AND operationType IN ({operationTypes:Array(String)})'
        : '';

    const query = `
      SELECT
        formatDateTime(timestamp, '%Y-%m-%d') AS date,
        sum(creditsUsedMicro) AS creditsUsedMicro
      FROM usageEvent
      WHERE workspaceId = {workspaceId:String}
        AND timestamp >= {periodStart:String}
        AND timestamp < {periodEnd:String}
        ${opTypeFilter}
        ${extraWhere}
      GROUP BY date
      ORDER BY date ASC
    `;

    const rows = await this.clickHouseService.select<TimeSeriesRowMicro>(
      query,
      {
        workspaceId,
        periodStart: formatDateTimeForClickHouse(periodStart),
        periodEnd: formatDateTimeForClickHouse(periodEnd),
        ...(operationTypes && operationTypes.length > 0
          ? { operationTypes }
          : {}),
        ...(extraParams ?? {}),
      },
    );

    const points = rows.map((row) => ({
      date: row.date,
      creditsUsed: row.creditsUsedMicro,
    }));

    return fillUsageTimeSeriesGaps({
      rows: points,
      periodStart,
      periodEnd,
    });
  }
}
