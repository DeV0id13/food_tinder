import {CATALOG_PAGE_SIZE} from '../constants.js';

export function defaultFavoriteFilters() {
  return {query: '', meal: '', maxTime: 0, sort: 'added', pageSize: CATALOG_PAGE_SIZE, offset: 0};
}

export function defaultCatalogFilters() {
  return {catalogQuery: '', catalogMeal: '', catalogMaxTime: 0, catalogFavoritesOnly: false, catalogSort: 'id', catalogOffset: 0, catalogPageSize: CATALOG_PAGE_SIZE};
}

// A guest workspace has an owner ID just like an account. authenticated only
// describes whether the visitor has registered credentials.
export function hasWorkspace(session) {
  return Boolean(session.authenticated || session.id != null);
}

export function createInitialState() {
  return {
    initialLoading: true,
    view: 'feed',
    session: {authenticated: false, id: null, email: null},
    sessionKnown: false,
    checkingSession: false,
    feed: null,
    feedStatus: 'idle',
    catalog: null,
    catalogStatus: 'idle',
    ...defaultCatalogFilters(),
    favoriteFilters: defaultFavoriteFilters(),
    favorites: null,
    favoritesStatus: 'idle',
    favoriteIds: new Set(),
    lastSwipe: null,
    plans: null,
    plansStatus: 'idle',
    plansError: null,
    planMode: 'list',
    planDraft: null,
    planConflict: null,
    restoredDraft: false,
    draftStorageUnavailable: false,
    activePlanId: null,
    activePlan: null,
    activePlanStatus: 'idle',
    shoppingPlanId: null,
    shopping: null,
    shoppingStatus: 'idle',
    shoppingPending: new Set(),
    hidePurchased: false,
    busy: null,
    error: null,
    authTab: 'login',
    authNotice: null,
    registeredEmail: '',
    accountForms: {},
    accountErrorForm: null,
    account: null,
    accountStatus: 'idle',
  };
}

export function clearPrivateState(state) {
  if (state.catalogFavoritesOnly) state.catalogOffset = 0;
  state.catalogFavoritesOnly = false;
  state.catalog = null;
  state.catalogStatus = 'idle';
  state.lastSwipe = null;
  state.account = null;
  state.accountStatus = 'idle';
  state.accountForms = {};
  state.accountErrorForm = null;
  state.authTab = 'login';
  state.registeredEmail = '';
  state.favoriteFilters.offset = 0;
  state.favorites = null;
  state.favoritesStatus = 'idle';
  state.favoriteIds = new Set();
  state.plans = null;
  state.plansStatus = 'idle';
  state.plansError = null;
  state.planMode = 'list';
  state.planDraft = null;
  state.planConflict = null;
  state.restoredDraft = false;
  state.draftStorageUnavailable = false;
  state.activePlanId = null;
  state.activePlan = null;
  state.activePlanStatus = 'idle';
  state.shoppingPlanId = null;
  state.shopping = null;
  state.shoppingStatus = 'idle';
  state.shoppingPending = new Set();
  state.hidePurchased = false;
}

export function setFavorites(state, favorites) {
  state.favorites = favorites;
  state.favoriteIds = new Set(favorites.map(({id}) => id));
}
