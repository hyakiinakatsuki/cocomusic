'use client';

import { LoaderCircle, LocateFixed } from 'lucide-react';
import { useIsPresent } from 'framer-motion';
import { createPortal } from 'react-dom';
import { usePlayer } from '@/components/player/player-store';
import { useIsClient } from '@/lib/client-only';
import { isEmptyTrack } from '@/lib/mock-data';
import styles from './FloatingTrackLocator.module.css';

/** One shared entry point, anchored to the content viewport rather than its scrolling rows. */
export function FloatingTrackLocator({ onLocate, locating = false, disabled = false, available = true }: {
  onLocate: () => void;
  locating?: boolean;
  disabled?: boolean;
  available?: boolean;
}) {
  const player = usePlayer();
  const isClient = useIsClient();
  const isPresent = useIsPresent();
  const layer = isClient ? document.getElementById('content-sheet-overlay') : null;
  const visible = layer && isPresent && available && player.playing && !isEmptyTrack(player.track) && !player.lyricsOpen && !player.queueOpen;
  const label = locating ? '正在查找当前播放歌曲' : '定位当前播放歌曲';

  return <>
    {/* Keep clearance while paused too, so hiding the control never shifts the last rows. */}
    <span hidden data-track-locator-slot />
    {visible && createPortal(
    <button
      type="button"
      className={styles.button}
      data-track-locator
      aria-label={label}
      aria-busy={locating || undefined}
      data-tooltip={label}
      data-tooltip-placement="top"
      disabled={disabled || locating}
      onClick={onLocate}
    >
      {locating ? <LoaderCircle size={20} aria-hidden className={styles.spinner} /> : <LocateFixed size={20} strokeWidth={1.8} aria-hidden />}
      <span>{locating ? '查找中…' : '定位当前歌曲'}</span>
    </button>,
    layer,
    )}
  </>;
}
