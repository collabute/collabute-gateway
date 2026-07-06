import { userNotificationTypeEnum } from './enums';

describe('userNotificationTypeEnum', () => {
  it('includes the meetings-phase notification types', () => {
    expect(userNotificationTypeEnum.enumValues).toEqual(
      expect.arrayContaining(['MEETING_STARTING_SOON', 'ACTION_ITEM_DETECTED']),
    );
  });

  it('includes the tasks-phase notification types', () => {
    expect(userNotificationTypeEnum.enumValues).toEqual(
      expect.arrayContaining(['TASK_COMMENTED', 'TASK_DUE_SOON', 'TASK_OVERDUE']),
    );
  });
});
