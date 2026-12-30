/**
 * The character(s) that start an in-game chat command, e.g. "-" in "-help". DCSServerBot also uses "-"
 * by default, so when running alongside it the default here becomes "!" and the two never both answer.
 * 1 to 3 characters, no letters, digits or spaces.
 */
export function resolveChatPrefix(raw: string | undefined, alongsideDcsServerBot: boolean): string {
  const fallback = alongsideDcsServerBot ? '!' : '-';
  const value = (raw ?? '').trim();
  if (!value) return fallback;
  if (/^[^\p{L}\p{N}\s]{1,3}$/u.test(value)) return value;
  console.warn(`[Chat] CHAT_COMMAND_PREFIX "${value}" isn't 1-3 symbols (no letters, digits or spaces); using "${fallback}".`);
  return fallback;
}

/** Old hooks can omit audience. Keep both bots' private commands out of the bridge. */
export function isPublicDcsChat(chat: { all?: boolean; isCommand?: boolean; message: string }, prefix: string): boolean {
  const text = chat.message.trimStart();
  return chat.all === true && !chat.isCommand && !text.startsWith(prefix)
    && !/^[!-](?:linkme|911|vote|yes|no|forgive|help)(?:\s|$)/i.test(text);
}
