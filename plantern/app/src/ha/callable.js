// The Home Assistant service domains a click in Plantern may call (decision 327, RF3): lights and things that switch on
// and off. One list for every path: Plantern's server (tools/ha/api.js), the direct connection and the Lovelace card
// (toggleCalls() in fixture.js) and the viewer's lamp list. A binding to anything else (a lock, an alarm, a cover) is
// shown, never switched, so a house from a shared storage cannot make a click open a door. Pure.

export const CALLABLE = ['light', 'switch', 'fan', 'input_boolean'];
/** Whether a click may switch this entity (by its domain). */
export const isCallable = entityId => CALLABLE.includes(String(entityId).split('.')[0]);
