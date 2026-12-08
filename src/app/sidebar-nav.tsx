import type { NavId } from '@/lib/finance-navigation'
import { navigationGroups } from '@/lib/finance-navigation'

// Grouped main menu shared by every sidebar. A group with one screen is a plain link; the others fold with
// <details>, opened for the group of the current screen, so the menu works without scripts.
export default function SidebarNav({ demo, current, id, hrefFor }: { demo: boolean; current: NavId; id?: string; hrefFor?: (id: NavId, href: string) => string }) {
  const { groups, footer } = navigationGroups(demo)
  const href = (itemId: NavId, value: string) => hrefFor ? hrefFor(itemId, value) : value
  const link = (item: { id: NavId; mark: string; label: string; href: string }, sub = false) =>
    <a key={item.id} className={sub ? 'nav-sub' : undefined} href={href(item.id, item.href)} aria-current={item.id === current ? 'page' : undefined} title={sub ? undefined : item.label}>
      {!sub && <span aria-hidden="true">{item.mark}</span>}<span>{item.label}</span>
    </a>
  return <nav id={id} className="sidebar-groups" aria-label="메인 메뉴">
    <div className="nav-main">
      {groups.map((group) => group.items.length === 1 ? link({ ...group.items[0], label: group.label, mark: group.mark })
        : <details key={group.label} open={group.items.some((item) => item.id === current)}>
          <summary title={group.label}><span aria-hidden="true">{group.mark}</span><span>{group.label}</span></summary>
          <div className="nav-items">{group.items.map((item) => link(item, true))}</div>
        </details>)}
    </div>
    {(footer.length > 0 || !demo) && <div className="nav-footer">
      {footer.map((item) => link(item))}
      {!demo && <form action="/auth/signout" method="post">
        <button type="submit" className="nav-signout"><span aria-hidden="true">↩</span><span>로그아웃</span></button>
      </form>}
    </div>}
  </nav>
}
