import type { InlineUiComponent } from '../contract.js'

export const button = {
  kind: 'inline',
  props: {
    type: { type: 'string', values: ['primary', 'default', 'warn'] },
    size: { type: 'string', values: ['default', 'mini'] },
    disabled: { type: 'boolean' },
    loading: { type: 'boolean' },
    block: { type: 'boolean' },
    openType: { type: 'string', values: ['contact', 'share', 'getPhoneNumber', 'getRealtimePhoneNumber', 'launchApp', 'openSetting', 'feedback', 'chooseAvatar', 'agreePrivacyAuthorization'] },
    formType: { type: 'string', values: ['submit', 'reset'] }
  },
  events: { tap: 'tap', click: 'tap' },
  root: {
    tag: 'button',
    map: [
      { prop: 'type', to: 'attr', name: 'type' },
      { prop: 'size', to: 'attr', name: 'size' },
      { prop: 'disabled', to: 'attr', name: 'disabled' },
      { prop: 'loading', to: 'attr', name: 'loading' },
      { prop: 'block', to: 'class', values: { true: 'fmp-ui-button-block' } },
      { prop: 'openType', to: 'attr', name: 'open-type' },
      { prop: 'formType', to: 'attr', name: 'form-type' }
    ],
    children: [{ slot: 'default' }]
  },
  wxss: '.fmp-ui-button-block { display: block; width: 100%; }'
} satisfies InlineUiComponent
