/**
 * Картинки и видео показывает любой плеер, остальное — только тот, который сообщил об этом в заголовке
 * X-Player-Features (типы через пробел, хранятся в displays.features). Плееру без нужной возможности такой
 * элемент не отправляется: он показал бы вместо него чёрный экран.
 */
export const parseFeatures = (header) => String(header ?? '').toLowerCase().split(/[\s,]+/).filter((f) => /^[a-z0-9-]{1,30}$/.test(f)).slice(0, 20).join(' ');
export const supports = (features, type) => type === 'image' || type === 'video' || String(features ?? '').split(' ').includes(type);

/** Если плейлист из-за этого опустел, его правила расписания не действуют и экран играет следующее по приоритету. */
export function onlySupported({ playlists, schedules, media }, features) {
  const skip = new Set(media.filter((m) => !supports(features, m.type)).map((m) => m.id));
  if (!skip.size) return { playlists, schedules, media };
  const emptied = new Set();
  const left = playlists.flatMap((p) => {
    const items = p.items.filter((i) => !skip.has(i.mediaId));
    if (p.items.length && !items.length) {
      emptied.add(p.id);
      return [];
    }
    return [{ ...p, items }];
  });
  return { playlists: left, schedules: schedules.filter((s) => !emptied.has(s.playlist_id)), media: media.filter((m) => !skip.has(m.id)) };
}
