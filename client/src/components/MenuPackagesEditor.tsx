/**
 * Menu packages in Settings › Menu & Catalogue: set menus sold at a price per
 * person (a shared menu, a canapé package). Proposals offer them under "Menu
 * options"; the client's proposal page and the BEO show what's in them.
 *
 * Saved in the same place proposals and BEOs already read (menu packages and
 * their items). Deleting one takes it off this list and off new proposals;
 * proposals that already have it keep it as sold.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { trpc } from "@/lib/trpc";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { scrollBehavior } from "@/lib/scrollBehavior";
import { MENU_PACKAGE_KINDS, menuPackageErrors, packagePrice, type MenuPackageKind } from "@shared/menuPackageForm";
import { duplicatePackageNameError } from "@shared/proposalPackages";

type Form = {
  name: string;
  type: MenuPackageKind;
  pricePerHead: string;
  description: string;
  chefNotes: string;
  isActive: boolean;
  catalogueItemIds: number[];
};

const EMPTY: Form = { name: "", type: "food", pricePerHead: "", description: "", chefNotes: "", isActive: true, catalogueItemIds: [] };

const LABEL = "font-bebas text-xs tracking-widest text-sage block mb-1";
const FIELD = "rounded-none border border-gold/30 focus-visible:ring-0 focus-visible:border-gold text-sm";
const BTN = "inline-flex items-center justify-center gap-1.5 min-h-11 px-4 font-bebas tracking-widest text-xs transition-colors disabled:opacity-50";

const kindLabel = (t: string) => MENU_PACKAGE_KINDS.find(k => k.value === t)?.label ?? "Food";
const priceText = (p: { pricePerHead?: string | null; customPriceLabel?: string | null }) =>
  p.customPriceLabel?.trim() ? p.customPriceLabel : p.pricePerHead != null ? `$${Number(p.pricePerHead).toFixed(2)} per person + GST` : "No price set";

export default function MenuPackagesEditor({ scrollOnOpen = false }: { scrollOnOpen?: boolean }) {
  const utils = trpc.useUtils();
  const { data: packages, isLoading } = trpc.menu.listPackages.useQuery();
  const { data: categories } = trpc.menuCatalog.listCategories.useQuery({ type: "all" });
  const { data: foodItems } = trpc.menuCatalog.listItems.useQuery({ type: "food" });
  const { data: drinkItems } = trpc.menuCatalog.listItems.useQuery({ type: "drink" });

  // null: no form; 0: adding; n: editing package n.
  const [editingId, setEditingId] = useState<number | null>(null);
  const [form, setForm] = useState<Form>(EMPTY);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const loaded = useRef<number | null>(null);
  const cardRef = useRef<HTMLDivElement | null>(null);
  const nameRef = useRef<HTMLInputElement | null>(null);
  const priceRef = useRef<HTMLInputElement | null>(null);
  const addRef = useRef<HTMLButtonElement | null>(null);

  const { data: details } = trpc.menu.getPackage.useQuery({ id: editingId ?? 0 }, { enabled: !!editingId });

  // ?sub=menu&stab=packages (the proposal builder's link) lands here. The
  // catalogue above is still loading then and pushes this card down, so it
  // is put back at the top each time the page above it grows, for a few
  // seconds or until they scroll, tap or press a key.
  useEffect(() => {
    const card = cardRef.current;
    if (!scrollOnOpen || !card) return;
    let frame = 0;
    const place = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => card.scrollIntoView({ block: "start" }));
    };
    const observer = new ResizeObserver(place);
    observer.observe(card.parentElement ?? card);
    const userMoves = ["wheel", "touchstart", "pointerdown", "keydown"] as const;
    const stop = () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
      clearTimeout(timer);
      for (const e of userMoves) window.removeEventListener(e, stop, true);
    };
    const timer = setTimeout(stop, 4000);
    for (const e of userMoves) window.addEventListener(e, stop, { capture: true, passive: true });
    place();
    return stop;
  }, [scrollOnOpen]);

  // Fill the form once the package's details arrive (not on every refetch).
  useEffect(() => {
    if (!editingId || !details || details.id !== editingId || loaded.current === editingId) return;
    loaded.current = editingId;
    setForm({
      name: details.name ?? "",
      type: (details.type as MenuPackageKind) ?? "food",
      pricePerHead: details.pricePerHead != null ? String(Number(details.pricePerHead)) : "",
      description: details.description ?? "",
      chefNotes: details.chefNotes ?? "",
      isActive: details.isActive !== false,
      // Every ticked item, including any deleted from the catalogue since
      // (listed under "No longer in your catalogue" so they can be unticked).
      catalogueItemIds: (details.items ?? []).map(i => i.catalogueItemId),
    });
  }, [editingId, details]);

  useEffect(() => {
    if (editingId !== null) requestAnimationFrame(() => nameRef.current?.focus());
  }, [editingId]);

  const close = () => {
    setEditingId(null);
    loaded.current = null;
    setForm(EMPTY);
    setErrors({});
    requestAnimationFrame(() => addRef.current?.focus());
  };
  const refresh = () => utils.menu.listPackages.invalidate();

  // A name another package already has is shown on the name field.
  const saveError = (fallback: string) => (e: { message: string; data?: { code?: string } | null }) => {
    if (e.data?.code === "CONFLICT") {
      setErrors(x => ({ ...x, name: e.message }));
      nameRef.current?.focus();
      return;
    }
    toast.error(e.message || fallback);
  };
  const create = trpc.menu.createPackage.useMutation({
    onSuccess: () => { refresh(); toast.success("Package added"); close(); },
    onError: saveError("Couldn't add the package. Try again."),
  });
  const update = trpc.menu.updatePackage.useMutation({
    onSuccess: () => { refresh(); utils.menu.getPackage.invalidate(); toast.success("Package saved"); close(); },
    onError: saveError("Couldn't save the package. Try again."),
  });
  const remove = trpc.menu.deletePackage.useMutation({
    onSuccess: () => { refresh(); toast.success("Package deleted. Proposals that already have it keep it."); },
    onError: (e) => toast.error(e.message || "Couldn't delete the package. Try again."),
  });

  // Catalogue items to pick from, by category. Hidden items only show when
  // they are already in the package, so unticking still works.
  const groups = useMemo(() => {
    const all = [...(foodItems ?? []), ...(drinkItems ?? [])];
    return (categories ?? []).map((c: any) => ({
      category: c,
      items: all.filter((i: any) => i.categoryId === c.id && (i.available || form.catalogueItemIds.includes(i.id))),
    })).filter(g => g.items.length > 0);
  }, [categories, foodItems, drinkItems, form.catalogueItemIds]);
  // Ticked items the catalogue no longer has (deleted after they were
  // ticked). The package keeps them, as sold, until they're unticked here.
  const removedItems = useMemo(() => {
    if (!foodItems || !drinkItems || !categories) return [];
    const shown = new Set(groups.flatMap(g => g.items.map((i: any) => i.id as number)));
    const names = new Map((details?.items ?? []).map(i => [i.catalogueItemId, i.name]));
    const ids = Array.from(new Set([...(details?.items ?? []).filter(i => !i.inCatalogue).map(i => i.catalogueItemId), ...form.catalogueItemIds]));
    return ids.filter(id => !shown.has(id)).map(id => ({ id, name: names.get(id) ?? "A deleted item" }));
  }, [groups, details, form.catalogueItemIds, foodItems, drinkItems, categories]);

  const toggleItem = (id: number) =>
    setForm(f => ({ ...f, catalogueItemIds: f.catalogueItemIds.includes(id) ? f.catalogueItemIds.filter(x => x !== id) : [...f.catalogueItemIds, id] }));

  const list = packages ?? [];
  const save = (e: React.FormEvent) => {
    e.preventDefault();
    const found = menuPackageErrors(form);
    if (!found.name) {
      // Checked again on the server; this just says so before sending.
      const before = list.find((p: any) => p.id === editingId);
      const renamed = !before || before.name.trim() !== form.name.trim() || before.type !== form.type;
      const clash = renamed ? duplicatePackageNameError(list, { id: editingId || undefined, type: form.type, name: form.name }) : null;
      if (clash) found.name = clash;
    }
    setErrors(found);
    if (found.name) { nameRef.current?.focus(); return; }
    if (found.price) { priceRef.current?.focus(); return; }
    if (Object.keys(found).length) return;
    // "$80", "1,200" and " 65 " are fine, as on the payment form.
    const price = packagePrice(form.pricePerHead);
    const payload = {
      name: form.name.trim(),
      type: form.type,
      description: form.description.trim(),
      chefNotes: form.chefNotes,
      isActive: form.isActive,
      catalogueItemIds: form.catalogueItemIds,
    };
    if (editingId) update.mutate({ id: editingId, ...payload, pricePerHead: price });
    else create.mutate({ ...payload, pricePerHead: price ?? undefined });
  };

  const saving = create.isPending || update.isPending;
  const proposalCount = editingId ? details?.proposalCount ?? 0 : 0;

  return (
    <div ref={cardRef} id="menu-packages" className="dante-card p-4 md:p-6 mt-6 scroll-mt-4">
      <div className="flex items-start justify-between gap-3 flex-wrap mb-3">
        <div className="min-w-0">
          <h2 className="font-bebas text-xs tracking-widest text-sage mb-1">MENU PACKAGES</h2>
          <p className="font-dm text-sm text-ink/70 max-w-prose">
            Set menus you sell at a price per person, like a shared menu or a canapé package. They show in the proposal builder under Menu options. Prices exclude GST.
          </p>
        </div>
        {editingId === null && (
          <button ref={addRef} type="button" onClick={() => { setForm(EMPTY); setErrors({}); loaded.current = 0; setEditingId(0); }}
            className={`${BTN} btn-forest text-cream`}>
            <Plus className="w-4 h-4" aria-hidden /> Add a package
          </button>
        )}
      </div>

      {editingId !== null && (
        <form onSubmit={save} noValidate aria-label={editingId ? `Edit ${form.name || "package"}` : "New menu package"}
          className="border border-gold/20 bg-linen/40 p-4 mb-4 space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="md:col-span-2">
              <label htmlFor="mp-name" className={LABEL}>NAME <span className="text-red-700">*</span></label>
              <Input id="mp-name" ref={nameRef} value={form.name} maxLength={255}
                onChange={e => setForm(f => ({ ...f, name: e.target.value }))}
                aria-invalid={errors.name ? true : undefined} aria-describedby={[errors.name ? "mp-name-error" : "", proposalCount > 0 ? "mp-name-note" : ""].filter(Boolean).join(" ") || undefined}
                placeholder="e.g. Shared menu, Canapé package" className={FIELD} />
              {errors.name && <p id="mp-name-error" className="font-dm text-xs text-red-700 mt-1">{errors.name}</p>}
              {proposalCount > 0 && (
                <p id="mp-name-note" className="font-dm text-xs text-ink/70 mt-1">
                  Already on {proposalCount} {proposalCount === 1 ? "proposal" : "proposals"}. {proposalCount === 1 ? "It keeps" : "They keep"} the name and price {proposalCount === 1 ? "it was" : "they were"} made with.
                  Ones you've sent also keep the description and menu your client saw, and the kitchen sheet (BEO) prints that too. Drafts show your changes, and so does a proposal once you send it again.
                </p>
              )}
            </div>
            <div>
              <label htmlFor="mp-kind" className={LABEL}>KIND</label>
              <select id="mp-kind" value={form.type} onChange={e => setForm(f => ({ ...f, type: e.target.value as MenuPackageKind }))}
                className="w-full min-h-11 border border-gold/30 bg-white px-2 text-sm font-dm">
                {MENU_PACKAGE_KINDS.map(k => <option key={k.value} value={k.value}>{k.label}</option>)}
              </select>
            </div>
            <div>
              <label htmlFor="mp-price" className={LABEL}>PRICE PER PERSON (EXCL. GST)</label>
              <Input id="mp-price" ref={priceRef} inputMode="decimal" value={form.pricePerHead}
                onChange={e => setForm(f => ({ ...f, pricePerHead: e.target.value }))}
                aria-invalid={errors.price ? true : undefined} aria-describedby={errors.price ? "mp-price-error" : "mp-price-hint"}
                placeholder="e.g. 65" className={FIELD} />
              {errors.price
                ? <p id="mp-price-error" className="font-dm text-xs text-red-700 mt-1">{errors.price}</p>
                : <p id="mp-price-hint" className="font-dm text-xs text-ink/70 mt-1">Leave blank if you price it on each proposal.</p>}
            </div>
            <div className="md:col-span-2">
              <label htmlFor="mp-description" className={LABEL}>SHORT DESCRIPTION</label>
              <Textarea id="mp-description" rows={2} value={form.description} maxLength={2000}
                onChange={e => setForm(f => ({ ...f, description: e.target.value }))}
                aria-invalid={errors.description ? true : undefined} aria-describedby={errors.description ? "mp-description-error" : undefined}
                placeholder="e.g. Five courses to share, served to the table" className={`${FIELD} resize-y`} />
              {errors.description && <p id="mp-description-error" className="font-dm text-xs text-red-700 mt-1">{errors.description}</p>}
            </div>
          </div>

          <fieldset>
            <legend className={LABEL}>WHAT'S IN IT</legend>
            {groups.length === 0 && removedItems.length === 0 ? (
              <p className="font-dm text-xs text-ink/70">Add dishes and drinks to your catalogue above, then tick the ones in this package.</p>
            ) : (
              <div className="max-h-80 overflow-y-auto border border-gold/20 bg-white p-3 space-y-3">
                {groups.map(g => (
                  <div key={g.category.id}>
                    <div className="font-dm text-sm font-semibold text-ink mb-1">{g.category.name}</div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-3">
                      {g.items.map((it: any) => (
                        <label key={it.id} className="flex items-center gap-2 min-h-11 cursor-pointer font-dm text-sm text-ink">
                          <input type="checkbox" className="w-4 h-4 accent-[var(--primary)]" checked={form.catalogueItemIds.includes(it.id)} onChange={() => toggleItem(it.id)} />
                          <span className="min-w-0">{it.name}{!it.available && <span className="text-ink/70"> (hidden from the menu)</span>}</span>
                        </label>
                      ))}
                    </div>
                  </div>
                ))}
                {removedItems.length > 0 && (
                  <div>
                    <div className="font-dm text-sm font-semibold text-ink">No longer in your catalogue</div>
                    <p className="font-dm text-xs text-ink/70 mb-1">Deleted from Menu &amp; Catalogue, but still in this package. Untick to take them out.</p>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-3">
                      {removedItems.map(it => (
                        <label key={it.id} className="flex items-center gap-2 min-h-11 cursor-pointer font-dm text-sm text-ink">
                          <input type="checkbox" className="w-4 h-4 accent-[var(--primary)]" checked={form.catalogueItemIds.includes(it.id)} onChange={() => toggleItem(it.id)} />
                          <span className="min-w-0">{it.name}</span>
                        </label>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
            <p className="font-dm text-xs text-ink/70 mt-1">{form.catalogueItemIds.length} ticked. Your client sees these on the proposal, and the kitchen sees them on the BEO.</p>
          </fieldset>

          <div>
            <label htmlFor="mp-menu" className={LABEL}>FULL MENU TEXT (OPTIONAL)</label>
            <Textarea id="mp-menu" rows={5} value={form.chefNotes}
              onChange={e => setForm(f => ({ ...f, chefNotes: e.target.value }))}
              aria-invalid={errors.menu ? true : undefined} aria-describedby={errors.menu ? "mp-menu-error" : "mp-menu-hint"}
              className={`${FIELD} resize-y font-dm`} />
            {errors.menu
              ? <p id="mp-menu-error" className="font-dm text-xs text-red-700 mt-1">{errors.menu}</p>
              : <p id="mp-menu-hint" className="font-dm text-xs text-ink/70 mt-1">Shown instead of the ticked items, if you'd rather write the menu out yourself.</p>}
          </div>

          <label className="flex items-center gap-2 min-h-11 cursor-pointer font-dm text-sm text-ink">
            <input type="checkbox" className="w-4 h-4 accent-[var(--primary)]" checked={form.isActive} onChange={e => setForm(f => ({ ...f, isActive: e.target.checked }))} />
            Offer it on new proposals
          </label>

          <div className="flex gap-2 flex-wrap">
            <button type="submit" disabled={saving || (!!editingId && !details)} className={`${BTN} btn-forest text-cream`}>
              {saving ? "Saving…" : editingId ? "Save package" : "Add package"}
            </button>
            <button type="button" onClick={close} className={`${BTN} border border-gold/30 text-ink/70 hover:border-forest hover:text-forest`}>Cancel</button>
          </div>
        </form>
      )}

      {isLoading ? (
        <p className="font-dm text-sm text-ink/70">Loading packages…</p>
      ) : list.length === 0 && editingId === null ? (
        <p className="font-dm text-sm text-ink/70">No packages yet.</p>
      ) : (
        <ul className="divide-y divide-gold/10 border border-gold/20 bg-white" aria-label="Menu packages">
          {list.map((p: any) => (
            <li key={p.id} className="flex items-center gap-3 px-3 py-2 flex-wrap">
              <div className="flex-1 min-w-[12rem]">
                <div className="font-dm text-sm font-semibold text-ink">
                  {p.name}
                  {!p.isActive && <span className="ml-2 font-dm text-xs font-normal text-ink/70">Not offered on new proposals</span>}
                </div>
                <div className="font-dm text-xs text-ink/70">{kindLabel(p.type)} · {priceText(p)}</div>
              </div>
              <button type="button" onClick={() => { setErrors({}); loaded.current = null; setEditingId(p.id); requestAnimationFrame(() => cardRef.current?.scrollIntoView({ behavior: scrollBehavior(), block: "start" })); }}
                aria-label={`Edit ${p.name}`} className={`${BTN} px-3 border border-gold/30 text-ink/70 hover:border-forest hover:text-forest`}>
                <Pencil className="w-3.5 h-3.5" aria-hidden /> Edit
              </button>
              <button type="button" disabled={remove.isPending}
                onClick={() => {
                  if (confirm(`Delete "${p.name}"? It comes off this list and off new proposals. Proposals that already have it keep it as sold.`)) {
                    if (editingId === p.id) close();
                    remove.mutate({ id: p.id });
                  }
                }}
                aria-label={`Delete ${p.name}`} className={`${BTN} px-3 border border-gold/30 text-red-700 hover:border-red-700`}>
                <Trash2 className="w-3.5 h-3.5" aria-hidden /> Delete
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
