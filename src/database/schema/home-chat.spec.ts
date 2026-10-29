import {
  HOME_CHAT_CONFIRMATION_ARTIFACT_TYPES,
  type HomeChatAssistantConfirmationDisplayPart,
} from './home-chat';

describe('home chat confirmation artifact types', () => {
  it('persists connector write previews like the Notion write preview', () => {
    expect(HOME_CHAT_CONFIRMATION_ARTIFACT_TYPES).toEqual(
      expect.arrayContaining(['notion_page_preview', 'connector_action_preview']),
    );

    const part: HomeChatAssistantConfirmationDisplayPart = {
      type: 'assistant_confirmation',
      pendingId: 'pending_1',
      artifactType: 'connector_action_preview',
      toolName: 'prepare_linear_create_issue',
      preview: { title: 'Create a Linear issue', providerType: 'linear', requiresConfirmation: true },
      confirmationState: 'pending',
    };
    expect(HOME_CHAT_CONFIRMATION_ARTIFACT_TYPES).toContain(part.artifactType);
  });

  it('keeps every type meeting-service persists, so a schema copy drops none', () => {
    expect(HOME_CHAT_CONFIRMATION_ARTIFACT_TYPES).toEqual(
      expect.arrayContaining([
        'task_preview',
        'bulk_task_preview',
        'calendar_event_preview',
        'schedule_preview',
        'email_preview',
        'notion_page_preview',
        'company_brain_preview',
        'booking_action_preview',
      ]),
    );
    expect(new Set(HOME_CHAT_CONFIRMATION_ARTIFACT_TYPES).size).toBe(
      HOME_CHAT_CONFIRMATION_ARTIFACT_TYPES.length,
    );
  });
});
