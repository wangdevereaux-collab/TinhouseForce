/* @license Enterprise */

import { isDefined } from 'twenty-shared/utils';

import {
  type UsageBreakdownItem,
  type UsageOperationTypeBreakdownItem,
} from 'src/engine/core-modules/usage/services/usage-analytics.service';

// Namespaces application-keyed rows away from operation-type rows, which share
// one key space.
export const APPLICATION_BREAKDOWN_KEY_PREFIX = 'APPLICATION:';

// App rows are keyed by application so a single app is a single row, labelled
// with the name it declares in its manifest. Rows whose application is gone
// have no name to show, so they fold back into their operation type.
export const buildUsageByOperationTypeItems = ({
  items,
  applicationNameById,
}: {
  items: UsageOperationTypeBreakdownItem[];
  applicationNameById: Map<string, string>;
}): UsageBreakdownItem[] => {
  const mergedItemByKey = new Map<string, UsageBreakdownItem>();

  for (const item of items) {
    const applicationName = isDefined(item.applicationId)
      ? applicationNameById.get(item.applicationId)
      : undefined;

    const key = isDefined(applicationName)
      ? `${APPLICATION_BREAKDOWN_KEY_PREFIX}${item.applicationId}`
      : item.operationType;

    const mergedItem = mergedItemByKey.get(key);

    mergedItemByKey.set(key, {
      key,
      label: applicationName,
      creditsUsed: (mergedItem?.creditsUsed ?? 0) + item.creditsUsed,
    });
  }

  return [...mergedItemByKey.values()].sort(
    (a, b) => b.creditsUsed - a.creditsUsed,
  );
};
