/** A card's picture from its CardGorilla link, or a plain card shape with the card's initial when there is none.
 * The image is loaded straight from CardGorilla's CDN without a referrer; nothing is copied to our storage. */
export default function CardImage({ src, name, size = 'md' }: { src?: string | null; name: string; size?: 'xs' | 'sm' | 'md' }) {
  return (
    <span className={'card-image card-image-' + size} data-empty={!src || undefined} aria-hidden={!src || undefined}>
      {src ? (
        // A plain img: the picture comes from CardGorilla as it is, and Next's optimizer would keep copies of it.
        // eslint-disable-next-line @next/next/no-img-element
        <img src={src} alt={name + ' 카드 이미지'} loading="lazy" referrerPolicy="no-referrer" decoding="async" />
      ) : (
        <b>{name.trim().slice(0, 1)}</b>
      )}
    </span>
  )
}
