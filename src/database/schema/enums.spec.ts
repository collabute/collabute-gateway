import { userNotificationTypeEnum } from './enums';

describe('userNotificationTypeEnum', () => {
  it('includes the meetings-phase notification types', () => {
    expect(userNotificationTypeEnum.enumValues).toEqual(
      expect.arrayContaining(['MEETING_STARTING_SOON', 'ACTION_ITEM_DETECTED']),
    );
  });
});
