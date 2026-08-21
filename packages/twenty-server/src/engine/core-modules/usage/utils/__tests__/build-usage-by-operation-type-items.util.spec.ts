/* @license Enterprise */

import { buildUsageByOperationTypeItems } from 'src/engine/core-modules/usage/utils/build-usage-by-operation-type-items.util';

const CALL_RECORDER_ID = 'application-call-recorder';
const ENRICHMENT_APP_ID = 'application-enrichment';

const applicationNameById = new Map([
  [CALL_RECORDER_ID, 'Call Recorder'],
  [ENRICHMENT_APP_ID, 'People Data Labs'],
]);

describe('buildUsageByOperationTypeItems', () => {
  it('labels app rows with the application name and leaves native rows on their operation type', () => {
    expect(
      buildUsageByOperationTypeItems({
        applicationNameById,
        items: [
          {
            operationType: 'AI_CHAT_TOKEN',
            applicationId: null,
            creditsUsed: 3,
          },
          {
            operationType: 'CALL_RECORDING',
            applicationId: CALL_RECORDER_ID,
            creditsUsed: 2,
          },
          {
            operationType: 'CODE_EXECUTION',
            applicationId: ENRICHMENT_APP_ID,
            creditsUsed: 1,
          },
        ],
      }),
    ).toEqual([
      { key: 'AI_CHAT_TOKEN', label: undefined, creditsUsed: 3 },
      {
        key: `APPLICATION:${CALL_RECORDER_ID}`,
        label: 'Call Recorder',
        creditsUsed: 2,
      },
      {
        key: `APPLICATION:${ENRICHMENT_APP_ID}`,
        label: 'People Data Labs',
        creditsUsed: 1,
      },
    ]);
  });

  it('merges every operation type an application bills into one row', () => {
    expect(
      buildUsageByOperationTypeItems({
        applicationNameById,
        items: [
          {
            operationType: 'CALL_RECORDING',
            applicationId: CALL_RECORDER_ID,
            creditsUsed: 2,
          },
          {
            operationType: 'CODE_EXECUTION',
            applicationId: CALL_RECORDER_ID,
            creditsUsed: 0.5,
          },
        ],
      }),
    ).toEqual([
      {
        key: `APPLICATION:${CALL_RECORDER_ID}`,
        label: 'Call Recorder',
        creditsUsed: 2.5,
      },
    ]);
  });

  it('folds spend from an uninstalled application back into its operation type', () => {
    expect(
      buildUsageByOperationTypeItems({
        applicationNameById: new Map(),
        items: [
          {
            operationType: 'CODE_EXECUTION',
            applicationId: null,
            creditsUsed: 1,
          },
          {
            operationType: 'CODE_EXECUTION',
            applicationId: ENRICHMENT_APP_ID,
            creditsUsed: 1.5,
          },
        ],
      }),
    ).toEqual([{ key: 'CODE_EXECUTION', label: undefined, creditsUsed: 2.5 }]);
  });

  it('orders rows by credits spent', () => {
    expect(
      buildUsageByOperationTypeItems({
        applicationNameById,
        items: [
          {
            operationType: 'AI_CHAT_TOKEN',
            applicationId: null,
            creditsUsed: 1,
          },
          {
            operationType: 'CALL_RECORDING',
            applicationId: CALL_RECORDER_ID,
            creditsUsed: 5,
          },
        ],
      }).map((item) => item.key),
    ).toEqual([`APPLICATION:${CALL_RECORDER_ID}`, 'AI_CHAT_TOKEN']);
  });
});
