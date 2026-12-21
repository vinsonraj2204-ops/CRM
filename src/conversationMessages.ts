import type { CrmConversationMessage } from "./api";

export function isNearBottom(
  element: Pick<HTMLElement, "scrollHeight" | "scrollTop" | "clientHeight">,
  threshold = 64,
): boolean {
  return element.scrollHeight - element.scrollTop - element.clientHeight <= threshold;
}

export function getConversationScrollAction(
  messageId: string | undefined,
  previousMessageId: string | null,
  atBottom: boolean,
): "none" | "follow" | "show-jump" {
  if (!messageId || messageId === previousMessageId) return "none";
  return atBottom ? "follow" : "show-jump";
}

export function mergeConversationMessages(
  current: CrmConversationMessage[],
  additions: CrmConversationMessage[],
): CrmConversationMessage[] {
  const messages = new Map(current.map((item) => [item.id, item]));
  for (const item of additions) messages.set(item.id, item);
  return [...messages.values()].sort((first, second) => {
    const timeDifference = new Date(first.occurred_at).getTime() - new Date(second.occurred_at).getTime();
    return timeDifference || first.id.localeCompare(second.id, undefined, { numeric: true });
  });
}

export function reconcileOptimisticMessage(
  current: CrmConversationMessage[],
  optimisticId: string,
  savedMessage: CrmConversationMessage,
): CrmConversationMessage[] {
  return mergeConversationMessages(
    current.filter((item) => item.id !== optimisticId),
    [savedMessage],
  );
}
