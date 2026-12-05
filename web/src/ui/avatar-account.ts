import {AVATAR_KEY, AVATAR_OUTFIT_SLOTS, sanitizeAvatar, type Avatar} from '../../../lib/avatar'
import {readJson} from '../lib/json'
import {cloneSave, flushThrottledSave, loadLocalSave, persistSaveSync} from '../game/save'
import {
  DEFAULT_OWNED_OUTFIT_ITEMS,
  DEFAULT_OWNED_OUTFIT_PRESETS,
  OUTFIT_ITEMS_BY_ID,
  starterOutfit,
  type EquippedOutfit,
} from '../game/catalog'
import {getState as getGameState} from '../game/state'
import {commitWardrobeSlice} from '../game/commerce'
import {resolveAvatarOutfit} from '../walk/character'
import {sameEquippedOutfit} from './outfit-catalog'

async function request(a?: Avatar, equipStarter = false, equipped?: EquippedOutfit) {
  const res = await fetch(
    '/api/me/avatar',
    a
      ? {
          method: 'PUT',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify({avatar: a, equipStarter, ...(equipped ? {equipped} : {})}),
        }
      : {},
  )
  if (!res.ok) throw Error('角色存档暂时无法同步，请重试')
  return sanitizeAvatar((await readJson<any>(res)).avatar)
}

/**
 * Mirrors a validated avatar + optional equipped outfit into `glol.save.v1`, `localStorage[AVATAR_KEY]`,
 * and in-memory `GameState.wardrobe` so walk / cover / net hot-update immediately without a page reload.
 */
export function mirrorAvatarState(
  a: Avatar,
  equipped?: EquippedOutfit,
  equipStarter = false,
  trustCloudOwned = false,
) {
  flushThrottledSave()
  const save = cloneSave(loadLocalSave().save)
  const ownedItems = new Set<string>([...DEFAULT_OWNED_OUTFIT_ITEMS, ...save.wardrobe.ownedItemIds])
  const ownedPresets = new Set<string>([...DEFAULT_OWNED_OUTFIT_PRESETS, ...save.wardrobe.ownedPresetIds])

  const targetOutfit = equipped
    ? resolveAvatarOutfit(a, equipped)
    : a.outfit
      ? resolveAvatarOutfit(a)
      : equipStarter
        ? starterOutfit(a.look)
        : {...save.wardrobe.equipped}

  const nextEquipped: EquippedOutfit = {...save.wardrobe.equipped}
  for (const slot of AVATAR_OUTFIT_SLOTS) {
    const candidate = targetOutfit[slot]
    if (candidate && OUTFIT_ITEMS_BY_ID[candidate]?.slot === slot) {
      // Cloud-validated equipped pieces (e.g. purchased on another device before local save synced) stay intact.
      if (trustCloudOwned && !ownedItems.has(candidate) && a.outfit?.[slot] === candidate) {
        ownedItems.add(candidate)
      }
      if (ownedItems.has(candidate)) {
        nextEquipped[slot] = candidate
      }
    }
  }

  const syncedAvatar: Avatar = a.outfit || equipped ? {...a, outfit: {...nextEquipped}} : a
  save.wardrobe = {
    ...save.wardrobe,
    ownedItemIds: [...ownedItems],
    ownedPresetIds: [...ownedPresets],
    equipped: nextEquipped,
  }
  save[AVATAR_KEY] = syncedAvatar
  save.updatedAt = Date.now()
  if (!persistSaveSync(save)) throw Error('本机存档写入失败，请重试')
  try {
    localStorage.setItem(AVATAR_KEY, JSON.stringify(syncedAvatar))
  } catch {}
  commitWardrobeSlice(save.wardrobe)
  return save
}

/**
 * Reconciles a cloud-fetched avatar against local save on non-edit sign-in.
 * When the local save belongs to the SAME character (`createdAt` matches) after `cloudReady`,
 * local `wardrobe.equipped` stays authoritative so stale prefetched `/api/me/avatar` responses
 * can never roll back unpushed in-game outfit swaps.
 */
export function resolveSignInAvatarSync(
  previous: Avatar,
  cached: Avatar | undefined,
  localEquipped: Readonly<EquippedOutfit>,
): {avatar: Avatar; outfit: EquippedOutfit; equipStarter: boolean; trustCloudOwned: boolean} {
  const sameCharacter = !!cached && cached.createdAt === previous.createdAt
  if (sameCharacter) {
    const outfit: EquippedOutfit = {...localEquipped}
    const avatar: Avatar = previous.outfit || cached.outfit ? {...previous, outfit} : previous
    return {avatar, outfit, equipStarter: false, trustCloudOwned: false}
  }
  const outfit = previous.outfit ? resolveAvatarOutfit(previous) : starterOutfit(previous.look)
  return {avatar: previous, outfit, equipStarter: !previous.outfit, trustCloudOwned: true}
}

// IDOK-216: the title screen fetches the record early; the first non-edit entry reuses it if it is still fresh.
let early: {owner: string; at: number; value: Promise<Avatar | undefined>} | undefined
export function prefetchAvatar(owner: string) {
  if (!early) {
    const value = request()
    value.catch(() => {})
    early = {owner, at: Date.now(), value}
  }
}
function takeEarly(owner?: string) {
  const hit = early && owner === early.owner && Date.now() - early.at < 120_000 ? early.value : undefined
  early = undefined
  return hit
}

export async function accountCharacter(nickname: string, edit = false, owner?: string) {
  const prefetched = edit ? undefined : takeEarly(owner)
  const previous = prefetched ? await prefetched.catch(() => request()) : await request()
  const localSave = loadLocalSave().save
  if (previous && !edit) {
    const cached = sanitizeAvatar(localSave[AVATAR_KEY])
    const plan = resolveSignInAvatarSync(previous, cached, localSave.wardrobe.equipped)
    const avatarDiff = JSON.stringify(cached) !== JSON.stringify(plan.avatar)
    const outfitDiff =
      !sameEquippedOutfit(localSave.wardrobe.equipped, plan.outfit) ||
      !sameEquippedOutfit(getGameState().wardrobe.equipped, plan.outfit)
    if (avatarDiff || outfitDiff) {
      mirrorAvatarState(plan.avatar, plan.outfit, plan.equipStarter, plan.trustCloudOwned)
      window.dispatchEvent(new CustomEvent('glol:avatar-change', {detail: plan.avatar}))
    } else {
      try {
        localStorage.setItem(AVATAR_KEY, JSON.stringify(plan.avatar))
      } catch {}
    }
    return false
  }

  const memWardrobe = getGameState().wardrobe
  const ownedItemIds = [
    ...new Set([...DEFAULT_OWNED_OUTFIT_ITEMS, ...localSave.wardrobe.ownedItemIds, ...memWardrobe.ownedItemIds]),
  ]
  const ownedPresetIds = [
    ...new Set([...DEFAULT_OWNED_OUTFIT_PRESETS, ...localSave.wardrobe.ownedPresetIds, ...memWardrobe.ownedPresetIds]),
  ]
  const cachedAvatar = sanitizeAvatar(localSave[AVATAR_KEY])
  const sameCharacterLocally = !!previous && !!cachedAvatar && cachedAvatar.createdAt === previous.createdAt
  const initialOutfit = previous
    ? sameCharacterLocally
      ? resolveAvatarOutfit(previous, memWardrobe.equipped)
      : resolveAvatarOutfit(previous)
    : undefined

  const {createCharacter} = await import('./creator')
  return createCharacter(
    nickname,
    previous,
    async (a, equipStarter, equipped) => {
      const nextEquipped = equipped ?? resolveAvatarOutfit(a)
      const outgoing: Avatar = {...a, outfit: {...nextEquipped}}
      const saved = await request(outgoing, equipStarter, nextEquipped)
      if (!saved) throw Error('外形保存失败，请重试')
      if (previous) window.dispatchEvent(new CustomEvent('glol:avatar-saved'))
      const resolvedSavedOutfit = resolveAvatarOutfit(saved)
      mirrorAvatarState(saved, resolvedSavedOutfit, equipStarter, true)
      window.dispatchEvent(new CustomEvent('glol:avatar-change', {detail: saved}))
    },
    {initialOutfit, ownedItemIds, ownedPresetIds},
  )
}
