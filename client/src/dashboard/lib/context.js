import { createContext, useContext } from 'react';

// The signed-in dashboard: who you are, the shop, permissions, badge counts and shell actions.
export const Dash = createContext(null);
export const useDash = () => useContext(Dash);

// AC-03: is this seller feature on for the shop? Features HeyQuicky hasn't flagged are always on.
export const featureOn = (me, id) => !id || me?.features?.[id] !== false;
