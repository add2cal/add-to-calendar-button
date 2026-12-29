import { LitElement, html, nothing, type TemplateResult } from 'lit';
import { atcbVersion, isBrowser, wcParams, wcProParams, wcBooleanParams, wcObjectParams, wcObjectArrayParams, wcArrayParams, wcNumberParams } from '../core/globals';
import { getActiveButton, createButtonInstance, deleteButtonInstance } from '../core/store';
import { atcbCssTemplate, ensure_style, prefetch_all_styles } from '../styles/css-template';
import { decorate_data } from '../core/decorate';
import { check_required, validate } from '../core/validate';
import { create_atcbl } from '../ui/generate';
import { buttonTemplate, renderButton } from '../ui/templates';
import { generate_rich_data } from '../generators/rich-data';
import { ensure_locale } from '../i18n/index';
import { close, toggle } from '../ui/control';
import { assert_no_script, parse_object_attribute, secure_content, secure_url, strip_unsafe_keys } from '../core/text';
import { manage_body_scroll, set_sizes } from '../ui/positioning';
import { log_event } from '../core/events';
import { generate_rsvp_form, generate_rsvp_button } from '../ui/pro';
import { prepare_ics_link, revoke_ics_blob_urls } from '../ui/ics-links';
import { render_group_overview } from '../ui/group-overview';
import { atcb_action } from '../action/index';
import { resolveAttributeName, hasConfigAttribute, getConfigAttribute, observedConfigAttributes } from '../compat/attributes';
import { fetch_with_context } from '../core/fetch';
import { groupOverviewSkeletonCss } from '../core/group-overview-skeleton';
import type { ATCBInputConfig, ATCBConfig } from '../types';

let initialGlobalInit = false;
// A detached element can retain its ID and return after another button mounts.
let buttonCount = 0;
const lightModeMutationObserver: Map<string, MutationObserver> = new Map();

const template = `<div class="atcb-initialized atcb-hidden"></div>`;

// structural stand-in for the AddToCalendarButton custom element, since the class itself
// is block-scoped inside the isBrowser() guard below and not usable as a type out here
interface ATCBHostElement extends HTMLElement {
  proOverride?: boolean;
}

interface ClientGroupOverviewSkeleton {
  wrapper: HTMLElement;
  skeleton: HTMLElement;
  style: HTMLStyleElement;
}

function create_client_group_overview_skeleton(host: ShadowRoot): ClientGroupOverviewSkeleton | null {
  const wrapper = host.querySelector('.atcb-initialized:not([data-atcb-ssr])') as HTMLElement | null;
  if (!wrapper) return null;
  const style = document.createElement('style');
  style.textContent = groupOverviewSkeletonCss;
  const nonce = csp_nonce(host);
  if (nonce) style.setAttribute('nonce', nonce);
  const skeleton = document.createElement('div');
  skeleton.className = 'atcb-group-overview atcb-group-overview-list atcb-ssr-group-overview-skeleton';
  skeleton.setAttribute('aria-hidden', 'true');
  for (const className of ['atcb-ssr-group-overview-select', 'atcb-ssr-group-overview-entry', 'atcb-ssr-group-overview-entry']) {
    const block = document.createElement('div');
    block.className = `atcb-ssr-skeleton ${className}`;
    skeleton.append(block);
  }
  wrapper.classList.remove('atcb-hidden');
  wrapper.classList.add('atcb-client-group-overview-loading');
  wrapper.setAttribute('aria-busy', 'true');
  wrapper.append(skeleton);
  host.prepend(style);
  return { wrapper, skeleton, style };
}

function remove_client_group_overview_skeleton(loading: ClientGroupOverviewSkeleton | null): void {
  if (!loading) return;
  loading.skeleton.remove();
  loading.style.remove();
  loading.wrapper.classList.remove('atcb-client-group-overview-loading');
  loading.wrapper.removeAttribute('aria-busy');
}

function is_group_overview(el: Element): boolean {
  const value = getConfigAttribute(el, 'groupOverview');
  return hasConfigAttribute(el, 'groupOverview') && (!value || value === '' || value === 'true' || value === '1');
}

function should_render_group_overview(el: Element, data: ATCBConfig): boolean {
  if (data.public_event_overview !== true) return false;
  if (data.subscribe === true) return is_group_overview(el);
  return true;
}

// we cannot load the custom element server-side - therefore, we check for a browser environment first
if (isBrowser()) {
  class AddToCalendarButton extends LitElement {
    // internal reactive state driving the lit render (no public reactive properties on
    // purpose: config params like `hidden`/`disabled` would collide with native element
    // semantics; attribute-driven re-initialization below provides the reactivity)
    static override properties = {
      _buttonTemplate: { state: true, attribute: false },
    };

    declare _buttonTemplate: TemplateResult | null;
    _ssrShellNodes: Element[];
    _deferLitRender: boolean;
    _initialized: Promise<void>;
    _initializedResolver!: () => void;
    state: { initializing: boolean; initialized: boolean; ready: boolean; updatePending: boolean };
    data: ATCBConfig;
    error: boolean;
    debug?: boolean;
    proOverride?: boolean;
    prokey?: string;
    identifier?: string;
    private renderPending = false;
    private updateRequested = false;
    private disconnectPending = false;
    private needsRebuild = false;
    _groupOverviewAbort?: AbortController;
    _clientGroupOverviewSkeleton?: ClientGroupOverviewSkeleton;

    constructor() {
      super();
      this._initialized = new Promise((resolve) => (this._initializedResolver = resolve));
      // a server-rendered declarative shadow root may already exist at upgrade time.
      // Adopt it instead of re-attaching (attachShadow would CLEAR the declarative
      // root) and remember its nodes: they keep the shell painted until the real
      // render is ready to swap in (see removeSsrShell)
      if (this.shadowRoot) {
        this._ssrShellNodes = Array.from(this.shadowRoot.children);
        this._deferLitRender = true;
      } else {
        // attach the shadow root in the constructor (Lit adopts a pre-attached root via
        // createRenderRoot below); delegatesFocus forwards host.focus() to the button
        this.attachShadow({ mode: 'open', delegatesFocus: true });
        this._ssrShellNodes = [];
        this._deferLitRender = false;
      }
      this._buttonTemplate = null;
      this.state = {
        initializing: false,
        initialized: false,
        ready: false,
        updatePending: false,
      };
      this.data = {};
      this.error = false;
    }

    // drop the server-rendered shell in the same synchronous block that makes the real
    // render visible: the browser never paints the in-between state, so the shell is
    // replaced without layout shift
    removeSsrShell(preserveStyleAssets = false): void {
      const preservedNodes: Element[] = [];
      for (const node of this._ssrShellNodes) {
        if (preserveStyleAssets && node.matches('style, link[rel="stylesheet"]')) {
          preservedNodes.push(node);
          continue;
        }
        node.remove();
      }
      this._ssrShellNodes = preservedNodes;
    }

    override createRenderRoot(): ShadowRoot {
      return this.shadowRoot!;
    }

    // while an adopted ssr shell is painted, lit must not touch the shadow root at
    // all: ANY committed template (even an empty one) clears the root's children and
    // would wipe the shell, leaving a blank gap until init finishes. Deferring the
    // update keeps the declarative content untouched (lit's own defer-hydration
    // pattern); the flag flips once the first real render completes (see below).
    protected override shouldUpdate(): boolean {
      return !this._deferLitRender;
    }

    override render(): TemplateResult {
      // the shell div carries NO bindings on itself: the init pipeline mutates its
      // classes/lang imperatively, and lit must not fight those mutations on re-render
      return html`<div class="atcb-initialized atcb-hidden">${this._buttonTemplate ?? nothing}</div>`;
    }

    override connectedCallback(): void {
      super.connectedCallback();
      // browsers without declarative shadow DOM leave the server-rendered template as
      // an inert light-DOM child - drop it and initialize client-only
      if (this._ssrShellNodes.length === 0) {
        this.querySelector(':scope > template[shadowrootmode]')?.remove();
      }
      if (!this.state.ready || this.needsRebuild) this.scheduleRender();
    }

    private scheduleRender(): void {
      if (this.renderPending) return;
      this.renderPending = true;
      // Keep first initialization and subsequent rebuilds non-blocking.
      setTimeout(async () => {
        if (!this.isConnected) {
          this.renderPending = false;
          return;
        }
        this.needsRebuild = false;
        this.updateRequested = false;
        try {
          if (this.state.ready) await this.updateComponent();
          else await this.initializeComponent();
        } finally {
          this.renderPending = false;
          if (this.needsRebuild) {
            // A real disconnect during an async render may leave late work behind.
            cleanup(this.shadowRoot!, this.identifier);
          }
          if (this.isConnected && (this.needsRebuild || this.updateRequested)) this.scheduleRender();
        }
      }, 0);
    }

    async initializeComponent(): Promise<void> {
      if (this.state.ready) {
        return;
      }
      // make sure the first lit render (the shell) has happened
      await this.updateComplete;
      // initial data fetch
      this.state.initializing = true;
      // first getting debug attr and saving it here - this is somehow independet of its copy at the data object
      const debugVal = getConfigAttribute(this, 'debug');
      this.debug = hasConfigAttribute(this, 'debug') && (!debugVal || debugVal === 'true' || debugVal === '') ? true : false;
      // same for proOverride
      if (hasConfigAttribute(this, 'proOverride')) {
        const proOverrideVal = getConfigAttribute(this, 'proOverride');
        this.proOverride = !proOverrideVal || proOverrideVal === 'true' || proOverrideVal === '' ? true : false;
      }
      // checking for PRO key and pull data if given
      try {
        const proKeyVal = getConfigAttribute(this, 'proKey');
        if (proKeyVal && proKeyVal !== '') {
          if (is_group_overview(this) && !this._deferLitRender) this._clientGroupOverviewSkeleton = create_client_group_overview_skeleton(this.shadowRoot!) || undefined;
          this.data = await get_pro_data(proKeyVal, this);
          if (this.data.proKey) this.prokey = this.data.proKey;
          if (should_render_group_overview(this, this.data)) {
            await this.initGroupOverview();
            this.state.initializing = false;
            this.state.initialized = true;
            this.state.ready = true;
            this._initializedResolver();
            return;
          }
          remove_client_group_overview_skeleton(this._clientGroupOverviewSkeleton || null);
          this._clientGroupOverviewSkeleton = undefined;
        } else {
          this.data.proKey = '';
          // if no data yet, we try reading attributes or the innerHTML of the host element
          this.data = (await process_inline_data(this, this.debug)) as unknown as ATCBConfig;
        }
      } catch (e) {
        remove_client_group_overview_skeleton(this._clientGroupOverviewSkeleton || null);
        this._clientGroupOverviewSkeleton = undefined;
        if (this.debug) {
          console.error(e);
          render_debug_msg(this.shadowRoot!, e);
        }
        // Failed initialization must not leave a server loading shell painted forever.
        this.removeSsrShell();
        this.error = true;
        this.state.initializing = false;
        this.state.ready = true;
        this._initializedResolver();
        return;
      }
      await this.initButton();
      this.state.initializing = false;
      this.state.initialized = true;
      this.state.ready = true;
      this._initializedResolver();
      return;
    }

    whenInitialized(): Promise<void> {
      return this._initialized;
    }

    override disconnectedCallback(): void {
      super.disconnectedCallback();
      if (this.disconnectPending) return;
      this.disconnectPending = true;
      // Moving a custom element also disconnects it. Preserve the live render if
      // it has already reconnected when the microtask runs.
      queueMicrotask(() => {
        this.disconnectPending = false;
        if (this.isConnected) return;
        this.needsRebuild = true;
        this._groupOverviewAbort?.abort();
        remove_client_group_overview_skeleton(this._clientGroupOverviewSkeleton || null);
        this._clientGroupOverviewSkeleton = undefined;
        cleanup(this.shadowRoot!, this.identifier);
        if (this.debug) {
          console.log('Add to Calendar Button "' + (this.identifier || this.getAttribute('identifier') || 'not yet initialized') + '" destroyed');
        }
      });
    }

    static override get observedAttributes(): string[] {
      // keep Lit's own observed attributes (also triggers its class finalization) and add
      // the official kebab-case names, the legacy spellings, and the control attributes
      const litObserved = (super.observedAttributes as string[] | undefined) ?? [];
      return [...new Set([...litObserved, ...observedConfigAttributes(wcParams)])];
    }

    override attributeChangedCallback(name: string, oldValue: string | null, newValue: string | null): void {
      super.attributeChangedCallback(name, oldValue, newValue);
      // return, if this is the very first run
      if (!this.state.ready) {
        return;
      }
      // mind that this only observes the actual attributes, not the innerHTML of the host (one would need to alter the instance attribute for that case)!
      if (this.debug && this.state.initialized) {
        // we only mention this, if it has been initialized (with Angular, e.g., a bound variable will get infused after the initial loading)
        console.log(`${name}'s value has been changed from ${oldValue} to ${newValue}`);
      }
      // Coalesce changes before a render starts, but keep changes made while it awaits.
      this.updateRequested = true;
      this.scheduleRender();
    }

    async updateComponent(): Promise<void> {
      // destroy and rebuild the button
      this.data = {};
      this._buttonTemplate = null;
      await this.updateComplete;
      const rootObj = this.shadowRoot!.querySelector('.atcb-initialized:not([data-atcb-ssr])') as HTMLElement | null;
      if (rootObj) {
        // reset the shell to its pristine state (v2 recreated the node; we reuse the
        // lit-rendered one). Foreign element children (e.g. an RSVP form) are removed;
        // lit's marker comment nodes must survive, so only element nodes go
        Array.from(rootObj.children).forEach((child) => child.remove());
        rootObj.className = 'atcb-initialized atcb-hidden';
        rootObj.removeAttribute('lang');
        rootObj.removeAttribute('style');
      }
      try {
        const proKeyVal = getConfigAttribute(this, 'proKey');
        if (proKeyVal && proKeyVal !== '') {
          if (is_group_overview(this) && !this._deferLitRender) this._clientGroupOverviewSkeleton = create_client_group_overview_skeleton(this.shadowRoot!) || undefined;
          this.data = await get_pro_data(proKeyVal, this);
          if (this.data.proKey) this.prokey = this.data.proKey;
          if (should_render_group_overview(this, this.data)) {
            cleanup(this.shadowRoot!, this.identifier);
            await this.initGroupOverview();
            return;
          }
          remove_client_group_overview_skeleton(this._clientGroupOverviewSkeleton || null);
          this._clientGroupOverviewSkeleton = undefined;
        } else {
          this.data = (await process_inline_data(this, this.debug)) as unknown as ATCBConfig;
        }
      } catch (e) {
        remove_client_group_overview_skeleton(this._clientGroupOverviewSkeleton || null);
        this._clientGroupOverviewSkeleton = undefined;
        if (this.debug) {
          console.error(e);
          render_debug_msg(this.shadowRoot!, e);
        }
        return;
      }
      cleanup(this.shadowRoot!, this.identifier);
      await this.initButton();
    }

    async initGroupOverview(): Promise<void> {
      if (!this.isConnected || this.needsRebuild) return;
      if (!this.identifier) this.identifier = 'atcb-btn-' + ++buttonCount;
      this.data.identifier = this.identifier;
      this.setAttribute('atcb-button-id', this.identifier);
      this.style.visibility = 'visible';
      this.style.opacity = '1';
      this.style.position = 'relative';
      const deferred = this._deferLitRender;
      const clientLoading = deferred ? null : this._clientGroupOverviewSkeleton || create_client_group_overview_skeleton(this.shadowRoot!);
      this._clientGroupOverviewSkeleton = clientLoading || undefined;
      this._groupOverviewAbort?.abort();
      const overviewAbort = new AbortController();
      this._groupOverviewAbort = overviewAbort;
      const attributes = read_attributes(this);
      const isSubscription = this.data.subscribe === true;
      const hideSubscriptionButton = (attributes.groupOverviewConfig as { 'no-subscribe-button'?: boolean } | undefined)?.['no-subscribe-button'] === true;
      const useSubscriptionOverview = isSubscription && !hideSubscriptionButton;
      if (useSubscriptionOverview) {
        this.data = await decorate_data(this.data);
        await ensure_locale(this.data);
        await validate(this.data);
      }
      // The fetched PRO config describes the subscription button and its style.
      // The overview controls themselves remain host attributes by design.
      const input = {
        ...this.data,
        groupOverview: attributes.groupOverview,
        groupOverviewConfig: attributes.groupOverviewConfig,
        prokey: this.data.proKey,
        subscribe: useSubscriptionOverview,
      } as ATCBInputConfig;
      let overview: Awaited<ReturnType<typeof render_group_overview>>;
      try {
        // Fetch and build off-DOM while an adopted SSR shell remains painted.
        overview = await render_group_overview(input, overviewAbort.signal, async (event, trigger) => {
          await atcb_action({ ...input, ...event, prokey: event.prokey, groupOverview: false, inlineRsvp: 'false', dev: input.dev === true || input.dev === 'true', listStyle: 'modal' }, trigger);
        });
      } catch (error) {
        // A failed overview must not leave an inert loading skeleton behind.
        remove_client_group_overview_skeleton(clientLoading);
        this._clientGroupOverviewSkeleton = undefined;
        if (!this.isConnected || overviewAbort.signal.aborted) {
          this.removeSsrShell();
          return;
        }
        if (deferred) {
          this._deferLitRender = false;
          this.requestUpdate();
          await this.updateComplete;
          this.removeSsrShell();
        }
        throw error;
      }
      if (!this.isConnected || overviewAbort.signal.aborted) {
        remove_client_group_overview_skeleton(clientLoading);
        this._clientGroupOverviewSkeleton = undefined;
        this.removeSsrShell();
        return;
      }
      if (deferred) {
        this._deferLitRender = false;
        this.requestUpdate();
        await this.updateComplete;
      }
      if (useSubscriptionOverview && !this.data.hidden) {
        set_light_mode(this.shadowRoot!, this.data);
        setup_state_management(this.data);
        set_global_event_listener(this.shadowRoot!, this.data);
        init_log(this.data.proKey, this.data.hideBranding, this.data.debug);
        let controls = overview.root.querySelector<HTMLElement>('.atcb-group-overview-controls');
        if (!controls) {
          controls = document.createElement('div');
          controls.className = 'atcb-group-overview-controls';
          controls.setAttribute('part', 'atcb-group-overview-controls');
          overview.root.prepend(controls);
        }
        const subscriptionButton = document.createElement('div');
        subscriptionButton.className = 'atcb-group-overview-subscribe';
        subscriptionButton.setAttribute('part', 'atcb-group-overview-subscribe');
        controls.append(subscriptionButton);
        renderButton(this.shadowRoot!, subscriptionButton, this.data);
      }
      const root = this.shadowRoot!.querySelector('.atcb-initialized:not([data-atcb-ssr])') as HTMLElement;
      this.shadowRoot!.prepend(overview.style);
      root.append(overview.root);
      remove_client_group_overview_skeleton(clientLoading);
      this._clientGroupOverviewSkeleton = undefined;
      root.classList.remove('atcb-hidden');
      this.removeSsrShell();
      if (useSubscriptionOverview) log_event('initialization', this.data.identifier!, this.data.identifier!);
    }

    async initButton(): Promise<boolean> {
      if (!this.state.initialized) {
        buttonCount = buttonCount + 1;
      }
      // set identifier first, no matter further validation
      // we use a stored one if available (the case, if destroyed before)
      if (this.identifier && this.identifier !== '') {
        this.data.identifier = this.identifier;
      } else {
        // and create one in all other cases
        if (this.data.identifier && this.data.identifier !== '') {
          if (!/^[\w-]+$/.test(this.data.identifier)) {
            this.data.identifier = '';
            if (this.debug) {
              let prefix = 'Add to Calendar Button';
              if (this.data.rsvp && Object.keys(this.data.rsvp).length > 0) {
                prefix = 'RSVP';
              }
              console.warn(prefix + ' generation: identifier invalid - using auto numbers instead');
            }
          } else {
            this.data.identifier = 'atcb-btn-' + this.data.identifier;
          }
        }
        if (this.data.identifier == null || this.data.identifier == '') {
          this.data.identifier = 'atcb-btn-' + buttonCount;
        }
        // we are copying the value to preserve it over re-building the data object
        this.identifier = this.data.identifier;
      }
      this.setAttribute('atcb-button-id', this.data.identifier!);
      // build
      try {
        this.style.visibility = 'visible';
        this.style.opacity = '1';
        this.style.position = 'relative';
        this.style.outline = 'none';
        await this.buildButton();
        return true;
      } catch (e) {
        if (this.debug) {
          console.error((e as { message?: string }).message ? (e as { message?: string }).message : e);
          render_debug_msg(this.shadowRoot!, e);
        }
        return false;
      }
    }

    // build the button
    async buildButton(): Promise<boolean> {
      const host = this.shadowRoot!;
      try {
        (host.host as Element).classList.add('add-to-calendar');
        // Rewrite dynamic dates, standardize line breaks and transform urls in the description
        const data = await decorate_data(this.data);
        this.data = data;
        // translations are needed synchronously at render time - load the pack first
        await ensure_locale(data);
        await validate(data);
        // with a deferred lit render (adopted ssr shell, see shouldUpdate), the very
        // first lit commit must already carry the real button: ANY earlier commit
        // clears the adopted shadow root and would wipe the painted shell. Therefore
        // the whole preparation below runs against a temporary holder and the
        // unhide/swap happens in one synchronous block after the single commit.
        const deferred = this._deferLitRender;
        let rootObj = host.querySelector('.atcb-initialized:not([data-atcb-ssr])') as HTMLElement | null;
        // ... and on success, load css and generate the button
        set_light_mode(host, data);
        if (rootObj) {
          rootObj.setAttribute('lang', data.language!);
        }
        // await the css (an on-demand style delta may need a fetch): the ssr shell
        // must stay painted until the style node actually sits in the shadow root,
        // otherwise the freshly rendered button flashes unstyled between shell swap
        // and style arrival
        const reuseSsrStyles = deferred && this._ssrShellNodes.some((node) => node.matches('style, link[rel="stylesheet"]'));
        const clientStylesReady = await load_css(host, rootObj, data, reuseSsrStyles);
        // eagerly prefetch all style deltas when runtime style switching is requested
        if (data.loadAllStyles) {
          prefetch_all_styles(data);
        }
        setup_state_management(data);
        // set global event listeners
        set_global_event_listener(host, data);
        init_log(data.proKey, data.hideBranding, data.debug);
        // generate the actual button or RSVP form (if not hidden)
        if (!data.hidden) {
          if (typeof generate_rsvp_form === 'function' && data.rsvp && Object.keys(data.rsvp).length > 0) {
            if (!data.inlineRsvp) {
              await generate_rsvp_button(host, data);
            } else {
              await generate_rsvp_form(host, data, rootObj as HTMLElement);
            }
          } else {
            // render the button via the lit template - in the deferred case, this is
            // the FIRST commit, atomically replacing the painted ssr shell
            this._deferLitRender = false;
            this._buttonTemplate = buttonTemplate(host, data);
            await this.updateComplete;
            rootObj = host.querySelector('.atcb-initialized:not([data-atcb-ssr])') as HTMLElement | null;
            if (deferred && rootObj) {
              rootObj.setAttribute('lang', data.language!);
              if (data.inline) {
                rootObj.style.display = 'inline-block';
                rootObj.classList.add('atcb-inline');
              } else if (data.buttonsList) {
                rootObj.classList.add('atcb-buttons-list');
              }
              rootObj.classList.remove('atcb-hidden');
            }
            host.querySelectorAll('.atcb-button-wrapper').forEach((wrapper) => {
              set_sizes(wrapper as HTMLElement, data.sizes!);
            });
            if (!data.subscribe) {
              data.options!.forEach((option) => {
                if (option !== 'apple' && option !== 'ical') return;
                const id = data.buttonsList ? data.identifier + '-' + option : data.identifier;
                const control = host.getElementById(id as string);
                if (control && (data.options!.length === 1 || data.buttonsList)) {
                  prepare_ics_link(host, data, control, option, data.dates!.length === 1 ? 0 : 'all', 'singleton');
                }
              });
            }
            if (data.debug) {
              console.log('Add to Calendar Button "' + data.identifier + '" created');
            }
          }
          // create schema.org data (https://schema.org/Event), if possible; not in the subscription case; and add it to the regular DOM
          if (!data.hideRichData && !data.subscribe && data.name && data.dates![0]!.location && data.dates![0]!.startDate) {
            generate_rich_data(data, host.host);
          }
        } else if (this._deferLitRender) {
          // hidden buttons never render a template - still release the deferral, so
          // future updates behave normally (the empty wrapper replaces the shell)
          this._deferLitRender = false;
          this.requestUpdate();
          await this.updateComplete;
        }
        // the real render is complete - swap out a server-rendered shell, if any
        // A bundled consumer may register a split style shortly after the main
        // module evaluates, while the main bundle cannot resolve a fetch base for
        // that asset. In that case, keep the already-correct SSR style/link nodes
        // and remove only the shell content. This avoids exposing an unstyled real
        // button between the server shell and a later client-side render.
        this.removeSsrShell(!clientStylesReady);
        // log event
        log_event('initialization', data.identifier!, data.identifier!);
        if (!data.proKey && data.hideBranding && !document.getElementById('atcb-reference')) {
          create_atcbl(document.body as unknown as ShadowRoot, false, false, true);
        }
        return true;
      } catch (e) {
        this.removeSsrShell();
        throw new Error((e as { message?: string }).message);
      }
    }
  }

  if (!customElements.get('add-to-calendar-button')) {
    customElements.define('add-to-calendar-button', AddToCalendarButton);
  }
}

// process inline data
async function process_inline_data(el: ATCBHostElement, debug = false): Promise<ATCBInputConfig> {
  // Attribute parsing/security failures must not be mistaken for JSON mode.
  let data: ATCBInputConfig = read_attributes(el);
  try {
    await check_required(data);
  } catch (attributeError) {
    // Detect script markup before textContent discards element wrappers.
    assert_no_script(el.innerHTML);
    // If the above fails, parse the inline JSON text before field cleanup.
    const slotInput = el.textContent?.trim();
    if (!slotInput) {
      if (Object.keys(data).length > 0) throw attributeError;
      throw new Error('Add to Calendar Button generation failed: No data provided.');
    }
    try {
      const jsonInput = secure_content(JSON.parse(slotInput)) as ATCBInputConfig;
      await check_required(jsonInput);
      data = jsonInput;
    } catch (jsonError) {
      // Log detailed error for debugging
      if (debug) {
        console.error(jsonError);
      }
      throw new Error('Add to Calendar Button generation failed: no data provided or missing required fields - see console logs for details');
    }
  }
  return data;
}

// read data attributes (official kebab-case names win over legacy spellings)
function read_attributes(el: ATCBHostElement, params: (keyof ATCBInputConfig)[] = wcParams): ATCBInputConfig {
  const data: { [key: string]: unknown } = {};
  for (let i = 0; i < params.length; i++) {
    // Parse structured attributes before cleanup, preserving JSON escapes.
    const attr = params[`${i}`]!;
    const attributeName = resolveAttributeName(el, attr);
    if (attributeName !== null) {
      const raw = el.getAttribute(attributeName)!;
      const structured = [...wcObjectParams, ...wcObjectArrayParams].includes(attr);
      const inputVal = attr === 'description' || attr === 'label' || structured ? raw : (secure_content(raw.replace(/(\\r\\n|\\n|\\r)/g, ''), false) as string);
      let val: unknown;
      if ((wcBooleanParams as (keyof ATCBInputConfig)[]).includes(attr)) {
        // if a boolean param has no value, it is handled as prop and set true
        val = !inputVal || inputVal === '' || inputVal.toLowerCase() === 'true' ? true : false;
      } else if ((wcObjectParams as (keyof ATCBInputConfig)[]).includes(attr)) {
        val = parse_object_attribute(inputVal);
      } else if ((wcObjectArrayParams as (keyof ATCBInputConfig)[]).includes(attr)) {
        const cleanedInput = (function () {
          if (!inputVal || inputVal === '') {
            return '[]';
          }
          if (inputVal.substring(0, 1) != '[') {
            return '[' + inputVal + ']';
          }
          return inputVal;
        })();
        val = strip_unsafe_keys(JSON.parse(cleanedInput));
      } else if ((wcArrayParams as (keyof ATCBInputConfig)[]).includes(attr)) {
        let arrVal = inputVal;
        if (inputVal.includes('[')) {
          arrVal = arrVal.substring(1, arrVal.length - 1);
        }
        if (inputVal.includes('"') || inputVal.includes("'")) {
          arrVal = arrVal.substring(1, arrVal.length - 1);
        }
        if (!inputVal.includes('|')) {
          // legacy support for translating options within the array. As this could include spaces, we skip them here
          arrVal = arrVal.replace(/\s/g, '');
        }
        if (arrVal.includes("','")) {
          val = arrVal.split("','");
        } else {
          val = arrVal.split('","');
        }
      } else if ((wcNumberParams as (keyof ATCBInputConfig)[]).includes(attr)) {
        // Retained ICS rules validate the entire decimal string after local and PRO data are combined.
        const recurrenceLimit = attr === 'recurrence_count' || attr === 'recurrence_interval';
        val = recurrenceLimit && (hasConfigAttribute(el, 'icsRdate') || hasConfigAttribute(el, 'proKey')) ? inputVal : parseInt(inputVal);
      } else {
        val = inputVal;
      }
      // only set, if no empty object or empty array
      if ((typeof val === 'object' && val !== null && Object.keys(val).length === 0) || (Array.isArray(val) && (val.length === 0 || (val.length === 1 && val[0] === '')))) {
        continue;
      }
      data[`${attr}`] = val;
    }
  }
  return secure_content(data) as ATCBInputConfig;
}

// destroy the button
function cleanup(host: ShadowRoot, identifier?: string): void {
  // cleaning up a little bit
  revoke_ics_blob_urls(identifier);
  close(host);
  unset_global_event_listener(identifier);
  const schemaEl = document.getElementById('atcb-schema-' + identifier);
  if (schemaEl) {
    schemaEl.remove();
  }
  Array.from(host.querySelectorAll('.atcb-debug-error-msg'))
    .concat(Array.from(host.querySelectorAll('style')))
    .concat(Array.from(host.querySelectorAll('link')))
    .concat(Array.from(host.querySelectorAll('.atcb-placeholder')))
    .concat(Array.from(host.querySelectorAll('.atcb-button-wrapper')))
    .forEach((el) => el.remove());
  deleteButtonInstance(`${identifier}`);
}

// set light mode
function set_light_mode(shadowRoot: ShadowRoot, data: ATCBConfig): void {
  // Safari + Firefox combat hack
  // could be removed (together with the global mutation observer on that) as soon as those browsers support the :host-context selector
  (shadowRoot.host as Element).classList.remove('atcb-dark', 'atcb-light', 'atcb-bodyScheme');
  const hostLightMode = (function () {
    if (data.lightMode == 'bodyScheme') {
      if (
        document.body.classList.contains('atcb-dark') ||
        document.documentElement.classList.contains('atcb-dark') ||
        document.body.classList.contains('atcp-dark') ||
        document.documentElement.classList.contains('atcp-dark') ||
        document.body.classList.contains('dark') ||
        document.documentElement.classList.contains('dark')
      ) {
        return 'dark';
      } else {
        return 'light';
      }
    }
    return data.lightMode;
  })();
  (shadowRoot.host as Element).classList.add('atcb-' + hostLightMode);
}

// get csp nonce
function csp_nonce(host: ShadowRoot): string | null {
  const cspnonceRegex = /[`'"()[\]{}<>\s]/;
  if (!(host.host as Element).hasAttribute('cspnonce')) {
    return null;
  }
  if (cspnonceRegex.test((host.host as Element).getAttribute('cspnonce')!)) {
    throw new Error('cspnonce input contains forbidden characters.');
  }
  return (host.host as Element).getAttribute('cspnonce');
}

// load the right css
async function load_css(host: ShadowRoot, rootObj: HTMLElement | null = null, data: ATCBConfig, reuseSsrStyles = false): Promise<boolean> {
  const nonceVal = csp_nonce(host);
  // add global no-scroll style
  if (!document.getElementById('atcb-global-style')) {
    const cssGlobalContent = document.createElement('style');
    cssGlobalContent.id = 'atcb-global-style';
    const scrollBarWidth = window.innerWidth - document.documentElement.clientWidth;
    cssGlobalContent.innerText = '.atcb-modal-no-scroll{overflow-y:hidden !important;-webkit-overflow-scrolling:touch;} body.atcb-modal-no-scroll{padding-right:' + scrollBarWidth + 'px;}.atcb-attribution{display:none;}';
    if (nonceVal) {
      cssGlobalContent.setAttribute('nonce', nonceVal);
    }
    document.head.append(cssGlobalContent);
  }
  // The SSR renderer already emitted the exact general CSS, selected delta,
  // overrides, and custom stylesheet link. Reuse those nodes for the first
  // hydrated render instead of resolving the same assets a second time. The
  // caller keeps them when this returns false.
  if (reuseSsrStyles) {
    return false;
  }
  // add hidden style
  const generalCssContent = document.createElement('style');
  const initWidth = data.inlineRsvp && data.rsvp && Object.keys(data.rsvp).length > 0 ? '100%' : 'fit-content';
  generalCssContent.innerText = `.atcb-initialized { display: block; position: relative; width: ${initWidth}; }.atcb-initialized.atcb-inline { display: inline-block; }.atcb-initialized.atcb-buttons-list { display: flex; flex-wrap: wrap; justify-content: center; gap: var(--buttonslist-gap); }.atcb-hidden { display: none; }`;
  if (nonceVal) {
    generalCssContent.setAttribute('nonce', nonceVal);
  }
  host.prepend(generalCssContent);
  // get custom override information
  const overrideDefaultCss = (function () {
    if (data.styleLight) {
      return ':host{' + secure_content(data.styleLight.replace(/(\\r\\n|\\n|\\r)/g, ''), false) + '}';
    }
    return '';
  })();
  const overrideDarkCss = (function () {
    if (data.styleDark) {
      // the next line is commented out, since it is currently not possible to use the :host-context selector in Safari and Firefox - the workaround is the global mutation observer setting the style at the host. We keep this line as a reminder, though.
      //const output = ':host(.atcb-dark), :host-context(html.atcb-dark):host(.atcb-bodyScheme), :host-context(body.atcb-dark):host(.atcb-bodyScheme) { ' + secure_content(data.styleDark.replace(/(\\r\\n|\\n|\\r)/g, ''), false) + ' }';
      return ':host(.atcb-dark){' + secure_content(data.styleDark.replace(/(\\r\\n|\\n|\\r)/g, ''), false) + '}';
    }
    return '';
  })();
  // we load custom styles dynamically
  if (data.customCss && data.customCss !== '') {
    const cssFile = document.createElement('link');
    cssFile.setAttribute('rel', 'stylesheet');
    cssFile.setAttribute('type', 'text/css');
    cssFile.setAttribute('href', data.customCss);
    if (nonceVal) {
      cssFile.setAttribute('nonce', nonceVal);
    }
    // if we have no rootObject, we are loading a modal in a new shadowDOM, which can and should be blocking.
    if (!rootObj) {
      // load the actual css (and re-show the content as soon as it is loaded)
      await loadExternalCssAsynch(cssFile, host, null, nonceVal, null, false, false, overrideDefaultCss + overrideDarkCss);
    } else {
      // else, it should be rather non-blocking.
      // first, create a button placeholder
      const placeholder = document.createElement('div');
      placeholder.classList.add('atcb-placeholder');
      host.prepend(placeholder);
      const placeholderCssContent = document.createElement('style');
      placeholderCssContent.innerText = '.atcb-placeholder { background-color: #777; border-radius: 200px; height: 40px; opacity: .3; width: 150px; }';
      if (nonceVal) {
        placeholderCssContent.setAttribute('nonce', nonceVal);
      }
      host.prepend(placeholderCssContent);
      // second, load the actual css (and remove the placeholder as soon as it is loaded)
      loadExternalCssAsynch(cssFile, host, rootObj, nonceVal, placeholder, data.inline, data.buttonsList, overrideDefaultCss + overrideDarkCss);
    }
    return true;
  }
  // otherwise, we load it from the style registry (inline core+default, on-demand deltas)
  const styleCss = await ensure_style(data);
  if (styleCss) {
    const cssContent = document.createElement('style');
    if (nonceVal) {
      cssContent.setAttribute('nonce', nonceVal);
    }
    // add style to element
    cssContent.innerText = styleCss + overrideDefaultCss + overrideDarkCss;
    host.prepend(cssContent);
  }
  if (rootObj) {
    if (data.inline) {
      rootObj.style.display = 'inline-block';
      rootObj.classList.add('atcb-inline');
    } else {
      if (data.buttonsList) {
        rootObj.classList.add('atcb-buttons-list');
      }
    }
    rootObj.classList.remove('atcb-hidden');
  }
  // `null` is intentional for style=none/custom and unstyle builds. For a normal
  // known/unknown style with core CSS available it means loading failed, so an SSR
  // host should retain its server-rendered style assets as a hydration fallback.
  return styleCss !== null || data.buttonStyle === 'none' || data.buttonStyle === 'custom' || !atcbCssTemplate['core'];
}

async function loadExternalCssAsynch(cssFile: HTMLLinkElement, host: ShadowRoot, rootObj: HTMLElement | null = null, nonceVal: string | null = null, placeholder: HTMLElement | null = null, inline: boolean = false, buttonsList: boolean = false, overrideCss: string = ''): Promise<void> {
  // load custom override information
  if (overrideCss !== '') {
    const cssContent = document.createElement('style');
    cssContent.innerText = overrideCss;
    if (nonceVal) {
      cssContent.setAttribute('nonce', nonceVal);
    }
    host.prepend(cssContent);
  }
  // load external css
  try {
    host.prepend(cssFile);
    // remove placeholder and render object as soon as loaded - only relevant if given
    await new Promise((resolve) => {
      cssFile.onload = resolve;
    });
    if (rootObj) {
      if (placeholder) {
        placeholder.remove();
      }
      if (inline) {
        rootObj.style.display = 'inline-block';
        rootObj.classList.add('atcb-inline');
      } else {
        if (buttonsList) {
          rootObj.classList.add('atcb-buttons-list');
        }
      }
      rootObj.classList.remove('atcb-hidden');
    }
  } catch (e) {
    console.log(e);
  }
}

function render_debug_msg(host: ShadowRoot, error: unknown): void {
  if (host.querySelector('.atcb-debug-error-msg')) return;
  const nonceVal = csp_nonce(host);
  const errorBanner = document.createElement('div');
  errorBanner.classList.add('atcb-debug-error-msg');
  const cssContent = document.createElement('style');
  cssContent.innerText = '.atcb-debug-error-msg { color: #bf2e2e; font-size: 12px; font-weight: bold; padding: 12px 15px; border: 2px solid #bf2e2e; max-width: 180px; border-radius: 13px; }';
  if (nonceVal) {
    cssContent.setAttribute('nonce', nonceVal);
  }
  host.prepend(cssContent);
  errorBanner.textContent = error as string;
  host.append(errorBanner);
}

// update global state management
function setup_state_management(data: ATCBConfig): void {
  const singleDates: { [key: string]: number[] } = {};
  for (let i = 0; i < data.options!.length; i++) {
    singleDates[data.options![`${i}`]!] = [];
    for (let id = 1; id <= data.dates!.length; id++) {
      // if cancelled and not ical type, we push 1, else 0
      if (data.dates![id - 1]!.status === 'cancelled') {
        singleDates[data.options![`${i}`]!]!.push(1);
      } else {
        singleDates[data.options![`${i}`]!]!.push(0);
      }
    }
  }
  createButtonInstance(data.identifier!, data, singleDates);
}

// SHARED FUNCTION TO GENERATE THE INIT LOG MESSAGE
function init_log(pro: string = '', hide: boolean = false, debug: boolean = false): void {
  if (!initialGlobalInit) {
    const versionOutput = (function () {
      if (debug) {
        return ' (version ' + atcbVersion + ')';
      }
      return '';
    })();
    if (pro !== '') {
      if (!hide || debug) console.log('Add to Calendar PRO script initialized' + versionOutput + ' | https://add-to-calendar-pro.com');
    } else {
      console.log('%c\nAdd to Calendar Button script initialized' + versionOutput + '\n' + 'see https://add-to-calendar-button.com for details.\n', 'font-weight: bold;');
      console.log('%c✨ PRO version available at https://add-to-calendar-pro.com ← check it out!', 'font-weight: bold; line-height: 60px;');
    }
    initialGlobalInit = true;
  }
}

// PULLING PRO DATA
async function get_pro_data(licenseKey?: string, el?: ATCBHostElement, directData: ATCBInputConfig & { proOverride?: boolean } = {}): Promise<ATCBConfig> {
  /*!
   *  @preserve
   *  PER LICENSE AGREEMENT, YOU ARE NOT ALLOWED TO REMOVE OR CHANGE THIS FUNCTION!
   */
  if (licenseKey && licenseKey !== '') {
    // Try to read data from server and log error if not possible
    try {
      const proOverride = el ? el.proOverride : directData.proOverride;
      const dataOverrides: { [key: string]: unknown } = el ? (read_attributes(el, proOverride ? wcParams : wcProParams) as unknown as { [key: string]: unknown }) : (directData as unknown as { [key: string]: unknown });
      const endpoint = `https://${dataOverrides.dev ? 'event-dev.caldn.net' : 'event.caldn.net'}/${licenseKey}/config.json`;
      const response = await fetch_with_context(endpoint);
      if (response.ok) {
        const data = strip_unsafe_keys(await response.json()) as ATCBConfig;
        if (proOverride) {
          const host = window.location.hostname || '';
          const domain = host.split('.').slice(-2).join('.');
          wcParams.forEach((key) => {
            if (Object.prototype.hasOwnProperty.call(dataOverrides, key) && (['hideBranding', 'ty', 'rsvp'].indexOf(key) === -1 || domain === 'caldn.net' || domain === 'add-to-calendar-pro.com')) {
              (data as { [key: string]: unknown })[`${key}`] = dataOverrides[`${key}`];
            }
          });
        } else {
          wcProParams.forEach((key) => {
            if (Object.prototype.hasOwnProperty.call(dataOverrides, key)) {
              (data as { [key: string]: unknown })[`${key}`] = dataOverrides[`${key}`];
            }
          });
        }
        if (dataOverrides.rsvp && Object.prototype.hasOwnProperty.call(dataOverrides.rsvp, 'none')) {
          delete data.rsvp;
        }
        if ((!data.name || data.name === '') && (!data.dates || data.dates[0]!.name === '')) {
          throw new Error('Not possible to read prokey config from server...');
        }
        if (data.landingpage!.domain && (data.landingpage!.domain as string) !== '' && secure_url(data.landingpage!.domain as string)) {
          data.domain = data.landingpage!.domain as string;
          delete data.landingpage;
        }
        if ((!data.proxy || (data.proxy as unknown as string) === '') && (!data.hideBranding || (data.hideBranding as unknown as string) === '')) {
          for (let i = 0; i < data.dates!.length; i++) {
            if (data.dates![`${i}`]!.description && data.dates![`${i}`]!.description !== '') {
              data.dates![`${i}`]!.description += '[br][br][p]Powered by add-to-calendar-pro.com[/p]';
            } else {
              data.dates![`${i}`]!.description = 'Powered by add-to-calendar-pro.com';
            }
          }
          if (data.description && data.description !== '') {
            data.description += 'Powered by add-to-calendar-pro.com';
          }
        }
        data.proKey = licenseKey;
        data.identifier = licenseKey;
        return data;
      }
      throw new Error('Not possible to read prokey config from server...');
    } catch (originalError) {
      console.error(originalError);
      const detail = originalError instanceof Error ? ` ${originalError.message}` : '';
      throw new Error(`prokey invalid or server not responding!${detail}`);
    }
  }
  return {} as ATCBConfig;
}

// GLOBAL KEYBOARD AND DEVICE LISTENERS
function set_global_event_listener(host: ShadowRoot, data: ATCBConfig): void {
  // return, if we are not in a browser
  if (!isBrowser()) {
    return;
  }
  // temporary listener to any class change at the body or html for the light mode Safari/Firefox hack
  if (data.lightMode == 'bodyScheme') {
    // disconnect any previous observer for this identifier to avoid leaking observers
    const existingObserver = lightModeMutationObserver.get(data.identifier!);
    if (existingObserver) {
      existingObserver.disconnect();
    }
    const observer = new MutationObserver(function (mutationsList) {
      mutationsList.forEach((mutation) => {
        if (mutation.attributeName === 'class') {
          set_light_mode(host, data);
        }
      });
    });
    observer.observe(document.documentElement, { attributes: true });
    observer.observe(document.body, { attributes: true });
    lightModeMutationObserver.set(data.identifier!, observer);
  }
  if (!initialGlobalInit) {
    // global listener for ESC key to close dropdown
    document.addEventListener('keyup', global_listener_keyup);
    // global listener for arrow key optionlist navigation
    document.addEventListener('keydown', global_listener_keydown);
    // global listener for any screen changes
    window.addEventListener('resize', global_listener_resize);
  }
}

function global_listener_keyup(event: KeyboardEvent): void {
  const host: ShadowRoot | null = (function () {
    const root = document.querySelector('[atcb-button-id="' + getActiveButton() + '"]');
    if (root) {
      return (root as HTMLElement).shadowRoot;
    }
    return null;
  })();
  if (host && event.key === 'Escape') {
    log_event('closeList', 'Ecs Hit', getActiveButton());
    toggle(host, 'close', '', '', true);
  }
}

function global_listener_keydown(event: KeyboardEvent): void {
  const host: ShadowRoot | null = (function () {
    const root = document.querySelector('[atcb-button-id="' + getActiveButton() + '"]');
    const rootModal = document.getElementById(getActiveButton() + '-modal-host');
    if (rootModal) {
      return (rootModal as HTMLElement).shadowRoot;
    }
    if (root) {
      return (root as HTMLElement).shadowRoot;
    }
    return null;
  })();
  // dialog pattern: while a modal without an option list is open, Tab cycles through
  // the modal's own focusable elements instead of escaping into the page behind it
  if (host && !host.querySelector('.atcb-list') && host.querySelector('.atcb-modal') && event.key === 'Tab') {
    event.preventDefault();
    const modals = host.querySelectorAll('.atcb-modal[data-modal-nr]');
    const topModal = modals.length > 0 ? modals[modals.length - 1]! : host.querySelector('.atcb-modal')!;
    const focusables = Array.from(topModal.querySelectorAll<HTMLElement>('button, a[href], input, select, textarea, [tabindex]:not([tabindex="-1"])')).filter((el) => !el.hasAttribute('disabled'));
    if (focusables.length > 0) {
      const active = (host as unknown as { activeElement: Element | null }).activeElement;
      const currentIndex = focusables.findIndex((el) => el === active);
      const nextIndex = (function () {
        if (event.shiftKey) {
          return currentIndex <= 0 ? focusables.length - 1 : currentIndex - 1;
        }
        return currentIndex === -1 || currentIndex === focusables.length - 1 ? 0 : currentIndex + 1;
      })();
      focusables[`${nextIndex}`]!.focus();
    }
    return;
  }
  if (host && host.querySelector('.atcb-list') && (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Tab')) {
    event.preventDefault();
    let targetFocus = 0;
    const currFocusOption = (host as unknown as { activeElement: Element | null }).activeElement as HTMLElement | null;
    const optionListCount = host.querySelectorAll('[role="menuitem"]').length;
    if (currFocusOption?.role === 'menuitem') {
      if (event.key === 'ArrowDown' && (currFocusOption.dataset.optionNumber as unknown as number) < optionListCount) {
        targetFocus = parseInt(currFocusOption.dataset.optionNumber!) + 1;
      } else if (event.key === 'Tab') {
        if (event.shiftKey) {
          // Shift+Tab: navigate backwards
          if ((currFocusOption.dataset.optionNumber as unknown as number) > 1) {
            targetFocus = parseInt(currFocusOption.dataset.optionNumber!) - 1;
          } else {
            targetFocus = optionListCount;
          }
        } else {
          // Tab: navigate forwards
          if ((currFocusOption.dataset.optionNumber as unknown as number) < optionListCount) {
            targetFocus = parseInt(currFocusOption.dataset.optionNumber!) + 1;
          } else {
            targetFocus = 1;
          }
        }
      } else if (event.key === 'ArrowUp' && (currFocusOption.dataset.optionNumber as unknown as number) >= 1) {
        targetFocus = parseInt(currFocusOption.dataset.optionNumber!) - 1;
      }
      if (targetFocus > 0) {
        (host.querySelector('[role="menuitem"][data-option-number="' + targetFocus + '"]') as HTMLElement)!.focus();
      }
    } else {
      switch (event.key) {
        default:
          (host.querySelector('[role="menuitem"][data-option-number="1"]') as HTMLElement)!.focus();
          break;
        case 'ArrowUp':
          (host.querySelector('[role="menuitem"][data-option-number="' + optionListCount + '"]') as HTMLElement)!.focus();
          break;
      }
    }
  }
}

function global_listener_resize(): void {
  const host: ShadowRoot | null = (function () {
    const root = document.querySelector('[atcb-button-id="' + getActiveButton() + '"]');
    const rootModal = document.getElementById(getActiveButton() + '-modal-host');
    if (rootModal) {
      return (rootModal as HTMLElement).shadowRoot;
    }
    if (root) {
      return (root as HTMLElement).shadowRoot;
    }
    return null;
  })();
  if (host) {
    const activeOverlay = host.querySelector('#atcb-bgoverlay');
    if (activeOverlay) {
      manage_body_scroll(host);
    }
  }
}

function unset_global_event_listener(identifier?: string): void {
  const observer = lightModeMutationObserver.get(identifier!);
  if (observer) {
    observer.disconnect();
    lightModeMutationObserver.delete(identifier!);
  }
}

export { template as shadowTemplate, unset_global_event_listener, load_css, set_light_mode, get_pro_data, init_log, setup_state_management, set_global_event_listener };
