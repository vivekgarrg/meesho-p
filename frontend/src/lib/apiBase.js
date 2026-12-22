// The address every API call starts from: the active business's own once one is
// chosen. A live binding — read `API` where it's used, never copy it at load time.
export let API = "/api";
export { API as API_BASE };

export function setActiveBusinessId(businessId) {
  API = businessId ? `/api/business/${businessId}` : "/api";
}
