const values = new Map<string, string>();

export const AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY = 1;
export const getItem = (key: string) => values.get(key) ?? null;
export const setItem = (key: string, value: string) => {
  values.set(key, value);
};
export const getItemAsync = async (key: string) => getItem(key);
export const setItemAsync = async (key: string, value: string) => setItem(key, value);
export const deleteItemAsync = async (key: string) => {
  values.delete(key);
};
