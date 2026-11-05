import { create } from 'zustand'

/** The rail's views. `home` is not a view — it is the absence of one: the stage
 *  is Yuri's, and nothing has taken it. */
export type ViewId =
  | 'home' | 'chat' | 'memory' | 'tools' | 'integrations' | 'routines' | 'team' | 'activity'
  | 'usage' | 'models' | 'settings' | 'harness'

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
  /** The one interrupting modal: Yuri PUSHING something at the user via the
   *  show_dashboard_modal tool. Rail views are not modals. */
  modal: ModalState;
  setView: (view: ViewId) => void;
  goHome: () => void;
  openModal: (title: string, content: string, type: ModalState['type']) => void;
  closeModal: () => void;
}

export const useUIStore = create<UIStore>((set) => ({
  view: 'home',
  modal: { isOpen: false, title: '', content: '', type: 'text' },

  setView: (view) => set({ view }),
  goHome: () => set({ view: 'home' }),

  openModal: (title, content, type) => set({ modal: { isOpen: true, title, content, type } }),
  closeModal: () => set((s) => ({ modal: { ...s.modal, isOpen: false } })),
}))
