import { create } from 'zustand'

/** The rail's views. `home` is not a view — it is the absence of one: the stage
 *  is Yuri's, and nothing has taken it. */
export type ViewId =
  | 'home' | 'chat' | 'screen' | 'memory' | 'tools' | 'integrations' | 'routines' | 'activity'
  | 'usage' | 'models' | 'settings'

export interface ModalState {
  isOpen: boolean;
  title: string;
  content: string;
  type: 'text' | 'code' | 'markdown';
}

interface UIStore {
  /** Which rail view is open. Drives .vpanel's data-open and the orb's
   *  `engaged` — everything the shell needs to know about "is Yuri holding the
   *  stage" is derived from this one value, so there is no second flag to keep
   *  in sync. */
  view: ViewId;
  /** The composer or a control has taken focus with no view open. She yields
   *  the stage for this too, and any view change clears it. */
  touched: boolean;
  /** The one interrupting modal: Yuri PUSHING something at the user via the
   *  show_dashboard_modal tool. Rail views are not modals. */
  modal: ModalState;
  setView: (view: ViewId) => void;
  goHome: () => void;
  setTouched: (touched: boolean) => void;
  openModal: (title: string, content: string, type: ModalState['type']) => void;
  closeModal: () => void;
}

export const useUIStore = create<UIStore>((set) => ({
  view: 'home',
  touched: false,
  modal: { isOpen: false, title: '', content: '', type: 'text' },

  // A view change re-derives engagement, so a stale `touched` must not keep her
  // in the corner after the user goes home.
  setView: (view) => set({ view, touched: false }),
  goHome: () => set({ view: 'home', touched: false }),
  setTouched: (touched) => set({ touched }),

  openModal: (title, content, type) => set({ modal: { isOpen: true, title, content, type } }),
  closeModal: () => set((s) => ({ modal: { ...s.modal, isOpen: false } })),
}))
