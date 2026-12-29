/**
 * FuckMP UI Wave 2 反向驱动编译器增强回归测试：
 * 1. 三层级联原生 `relations` `provide`/`inject`（Form -> FormItem -> Control）正序与逆序挂载同步广播及防环保护
 * 2. `provide(key, { ... })` 对象字面量内联 `toRef(props, 'key', default?)`、`props.key`、`computed(...)`、`ref(...)`、`toRef(reactive, 'key')` 成员提升
 * 3. `useTemplateRef<FormInst>('formRef')` + `defineExpose({ validate, restoreValidation })` 跨实例同步/异步方法返回值
 */

import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Vue3MiniprogramCompiler } from '@/compiler/compiler.js'
import {
  createWeChatInstance,
  flushWeChatWatchers,
  linkWeChatRelations,
  loadWeChatRegistration,
  runWeChatLifecycle,
  setWeChatProperties
} from '../helpers/native-wechat.js'

let root = ''

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'fmp-wave2-'))
})

afterEach(async () => {
  if (root) await rm(root, { recursive: true, force: true })
})

async function compileProject(sources: Record<string, string>) {
  const input = join(root, 'src')
  const output = join(root, 'dist')
  await Promise.all(
    Object.entries(sources).map(async ([name, sfc]) => {
      const file = join(input, `${name}.vue`)
      await mkdir(dirname(file), { recursive: true })
      await writeFile(file, sfc)
    })
  )
  const result = await new Vue3MiniprogramCompiler({ input, output, appId: 'touristappid' }).compile()
  return { result, output }
}

describe('Wave 2 编译器协同增强', () => {
  it('支持三层 Form -> FormItem -> Control 原生 relations 级联、provide 对象字面量内联 toRef(props)/响应式成员与 useTemplateRef + defineExpose 异步校验', async () => {
    const { result, output } = await compileProject({
      'components/MiniForm': `
        <template fmp-mode="native">
          <view class="mini-form"><slot /></view>
        </template>
        <script setup lang="ts">
        import { computed, provide, reactive, ref, toRef } from 'vue'

        interface FormRule {
          required?: boolean
          message?: string
        }

        const props = withDefaults(defineProps<{
          model?: Record<string, unknown>
          rules?: Record<string, FormRule>
          disabled?: boolean
          size?: 'small' | 'medium' | 'large'
          labelPlacement?: 'top' | 'left'
        }>(), {
          disabled: false,
          labelPlacement: 'top'
        })

        const localState = reactive({ round: 0 })
        const fields: Array<{ path: string; validateField: () => string; clearField: () => void }> = []
        const placementAlias = props.labelPlacement

        function registerField(entry: { path: string; validateField: () => string; clearField: () => void }) {
          fields.push(entry)
        }

        function unregisterField(path: string) {
          const idx = fields.findIndex(item => item.path === path)
          if (idx >= 0) fields.splice(idx, 1)
        }

        async function validate(): Promise<{ valid: boolean; errors: string[] }> {
          localState.round += 1
          const errors: string[] = []
          for (const field of fields) {
            const msg = field.validateField()
            if (msg) errors.push(msg)
          }
          return { valid: errors.length === 0, errors }
        }

        function restoreValidation(): number {
          for (const field of fields) field.clearField()
          return fields.length
        }

        provide('wave2-form', {
          model: toRef(props, 'model'),
          rules: toRef(props, 'rules'),
          size: toRef(props, 'size', 'medium'),
          disabled: computed(() => Boolean(props.disabled)),
          placement: placementAlias,
          inlinePlacement: props.labelPlacement,
          badge: ref('beta'),
          round: toRef(localState, 'round'),
           echoedSize: toRef(() => props.size ?? 'medium'),
          registerField,
          unregisterField
        })

        defineExpose({ validate, restoreValidation })
        </script>
      `,
      'components/MiniFormItem': `
        <template fmp-mode="native">
          <view class="mini-form-item">
            <text class="placement">{{ mergedPlacement }}</text>
            <text v-if="feedbackText" class="feedback">{{ feedbackText }}</text>
            <slot />
          </view>
        </template>
        <script setup lang="ts">
        import { computed, inject, onMounted, onUnmounted, provide, ref } from 'vue'

        interface FormContext {
          model: { value?: Record<string, unknown> }
          rules: { value?: Record<string, { required?: boolean; message?: string }> }
          size: { value: 'small' | 'medium' | 'large' }
          disabled: { value: boolean }
          placement: 'top' | 'left'
          round: { value: number }
          registerField: (entry: { path: string; validateField: () => string; clearField: () => void }) => void
          unregisterField: (path: string) => void
        }

        const props = withDefaults(defineProps<{
          path?: string
          disabled?: boolean
          size?: 'small' | 'medium' | 'large'
        }>(), {
          path: ''
        })

        const form = inject<FormContext | null>('wave2-form', null)
        const innerError = ref('')

        const mergedDisabled = computed(() => Boolean(props.disabled) || Boolean(form?.disabled?.value))
        const mergedSize = computed(() => props.size || form?.size?.value || 'medium')
        const mergedPlacement = computed(() => form?.placement || 'top')
        const mergedStatus = computed(() => (innerError.value ? 'error' : ''))
        const feedbackText = computed(() => innerError.value)

        function validateField(): string {
          if (!props.path) return ''
          const rule = form?.rules?.value?.[props.path]
          const val = form?.model?.value?.[props.path]
          if (rule?.required && (val === undefined || val === null || String(val).trim() === '')) {
            innerError.value = rule.message || '必填项'
            return innerError.value
          }
          innerError.value = ''
          return ''
        }

        function clearField() {
          innerError.value = ''
        }

        onMounted(() => {
          if (props.path && form) {
            form.registerField({ path: props.path, validateField, clearField })
          }
        })

        onUnmounted(() => {
          if (props.path && form) {
            form.unregisterField(props.path)
          }
        })

        provide('wave2-form-item', {
          disabled: mergedDisabled,
          size: mergedSize,
          status: mergedStatus,
          round: computed(() => form?.round?.value ?? 0)
        })
        </script>
      `,
      'components/MiniControl': `
        <template fmp-mode="native">
          <view :class="summary">{{ summary }}</view>
        </template>
        <script setup lang="ts">
        import { computed, inject } from 'vue'

        interface FormItemContext {
          disabled: { value: boolean }
          size: { value: string }
          status: { value: string }
          round: { value: number }
        }

        const props = defineProps<{ disabled?: boolean; size?: string; status?: string }>()
        const formItem = inject<FormItemContext | null>('wave2-form-item', null)

        const finalDisabled = computed(() => Boolean(props.disabled) || Boolean(formItem?.disabled?.value))
        const finalSize = computed(() => props.size || formItem?.size?.value || 'medium')
        const finalStatus = computed(() => props.status || formItem?.status?.value || 'normal')
        const summary = computed(() =>
          [finalSize.value, finalDisabled.value ? 'disabled' : 'enabled', finalStatus.value || 'normal', 'r' + (formItem?.round?.value ?? 0)].join(':')
        )
        </script>
      `,
      'pages/index/index': `
        <template>
          <view>
            <MiniForm ref="formRef" :model="model" :rules="rules" :disabled="disabled" :size="size" label-placement="left">
              <MiniFormItem path="username">
                <MiniControl />
              </MiniFormItem>
            </MiniForm>
          </view>
        </template>
        <script setup lang="ts">
        import { reactive, ref, useTemplateRef } from 'vue'
        import MiniForm from '../../components/MiniForm.vue'
        import MiniFormItem from '../../components/MiniFormItem.vue'
        import MiniControl from '../../components/MiniControl.vue'

        interface FormInst {
          validate: () => Promise<{ valid: boolean; errors: string[] }>
          restoreValidation: () => number
        }

        const formRef = useTemplateRef<FormInst>('formRef')
        const model = reactive({ username: '' })
        const rules = { username: { required: true, message: '请输入用户名' } }
        const disabled = ref(false)
        const size = ref<'small' | 'medium' | 'large'>('large')
        const lastValid = ref<boolean | null>(null)
        const lastErrors = ref<string[]>([])
        const restoredCount = ref(0)

        async function submitForm() {
          const res = await formRef.value?.validate()
          if (res) {
            lastValid.value = res.valid
            lastErrors.value = res.errors
          }
        }

        function resetForm() {
          restoredCount.value = formRef.value?.restoreValidation() ?? 0
        }
        </script>
      `
    })

    expect(result.errors).toEqual([])
    expect(result.warnings).toEqual([])

    const sharedModules = new Map<string, { exports: unknown }>()
    const pageReg = await loadWeChatRegistration(output, 'pages/index/index', 'Page', sharedModules)
    const formReg = await loadWeChatRegistration(output, 'components/MiniForm', 'Component', sharedModules)
    const itemReg = await loadWeChatRegistration(output, 'components/MiniFormItem', 'Component', sharedModules)
    const ctrlReg = await loadWeChatRegistration(output, 'components/MiniControl', 'Component', sharedModules)

    expect(formReg.options.behaviors).toContain('wx://component-export')
    expect(typeof formReg.options.export).toBe('function')

    const page = createWeChatInstance(pageReg.options)
    const form = createWeChatInstance(formReg.options, {
      model: { username: '' },
      rules: { username: { required: true, message: '请输入用户名' } },
      disabled: false,
      size: 'large',
      labelPlacement: 'left'
    })
    const item = createWeChatInstance(itemReg.options, { path: 'username' })
    const ctrl = createWeChatInstance(ctrlReg.options, {})

    const exportedForm = form.export.call(form)
    Object.assign(page, {
      selectComponent: () => exportedForm
    })

    runWeChatLifecycle(page, 'onLoad')
    runWeChatLifecycle(form, 'attached')
    runWeChatLifecycle(item, 'attached')
    runWeChatLifecycle(ctrl, 'attached')

    // 故意采用逆序关联：叶子 Control 先关联 FormItem，随后 FormItem 再关联根 Form
    const unlinkCtrl = linkWeChatRelations(ctrl, [item, form])
    expect(ctrl.data.summary).toBe('medium:enabled:normal:r0')

    const unlinkItem = linkWeChatRelations(item, [form])
    // FormItem 关联到 Form 后，refreshInjects 同步向下游 Control 级联广播 size='large' 与 placement='left'
    expect(item.data.mergedPlacement).toBe('left')
    expect(ctrl.data.summary).toBe('large:enabled:normal:r0')

    await runWeChatLifecycle(ctrl, 'ready')
    await runWeChatLifecycle(item, 'ready')
    await runWeChatLifecycle(form, 'ready')
    await runWeChatLifecycle(page, 'onReady')

    // 顶层 Form 属性变更 -> 同步穿透 FormItem 更新到第 3 层 Control
    setWeChatProperties(form, { disabled: true, size: 'small' })
    expect(ctrl.data.summary).toBe('small:disabled:normal:r0')

    // 通过页面 useTemplateRef<FormInst>('formRef') 调用 defineExpose 的异步 validate()
    await page.submitForm()
    expect(page.data.lastValid).toBe(false)
    expect(page.data.lastErrors).toEqual(['请输入用户名'])
    expect(item.data.feedbackText).toBe('请输入用户名')
    // FormItem 内部 innerError 更新后同步穿透到 Control status='error' 且 round='r1'
    expect(ctrl.data.summary).toBe('small:disabled:error:r1')

    // 调用 restoreValidation() 同步恢复状态并拿到数值返回值
    page.resetForm()
    expect(page.data.restoredCount).toBe(1)
    expect(item.data.feedbackText).toBe('')
    expect(ctrl.data.summary).toBe('small:disabled:normal:r1')

    // 更新 model 数据后再次异步校验通过
    setWeChatProperties(form, { model: { username: 'uxiew' }, disabled: false })
    await page.submitForm()
    expect(page.data.lastValid).toBe(true)
    expect(page.data.lastErrors).toEqual([])
    expect(ctrl.data.summary).toBe('small:enabled:normal:r2')

    await flushWeChatWatchers()
    unlinkCtrl()
    unlinkItem()
    runWeChatLifecycle(ctrl, 'detached')
    runWeChatLifecycle(item, 'detached')
    runWeChatLifecycle(form, 'detached')
    runWeChatLifecycle(page, 'onUnload')
  })

  it('对页面内 provide 对象字面量引用 props、动态 props 属性名及相互关联防环保持严格保护', async () => {
    const pagePropAttempt = await compileProject({
      'pages/index/index': `
        <template><view /></template>
        <script setup lang="ts">
        import { provide, toRef } from 'vue'
        const props = defineProps<{ title?: string }>()
        provide('bad', { title: toRef(props, 'title') })
        </script>
      `
    })
    expect(pagePropAttempt.result.errors[0]?.message).toContain('页面和 app.vue 没有原生组件 props')

    await rm(join(root, 'src'), { recursive: true, force: true })
    await rm(join(root, 'dist'), { recursive: true, force: true })

    const dynamicPropAttempt = await compileProject({
      'components/BadProvide': `
        <template><view /></template>
        <script setup lang="ts">
        import { provide } from 'vue'
        const props = defineProps<{ title?: string }>()
        const key = 'title' as keyof typeof props
        provide('bad', { title: props[key] })
        </script>
      `,
      'pages/index/index': `
        <template><BadProvide /></template>
        <script setup lang="ts">
        import BadProvide from '../../components/BadProvide.vue'
        </script>
      `
    })
    expect(dynamicPropAttempt.result.errors[0]?.message).toContain('props 提供值必须使用静态属性名')

    await rm(join(root, 'src'), { recursive: true, force: true })
    await rm(join(root, 'dist'), { recursive: true, force: true })

    // 相互 provide/inject 环路在 refreshInjects 中安全终止，不发生无限递归
    const cycleProject = await compileProject({
      'components/NodeA': `
        <template><view>{{ bVal }}</view></template>
        <script setup lang="ts">
        import { computed, inject, provide, ref } from 'vue'
        const aCount = ref(1)
        const b = inject<{ count: { value: number } } | null>('ctx-b', null)
        const bVal = computed(() => (b?.count?.value ?? 0) + aCount.value)
        function bump() {
          aCount.value += 1
        }
        provide('ctx-a', { count: aCount })
        defineExpose({ bump })
        </script>
      `,
      'components/NodeB': `
        <template><view>{{ aVal }}</view></template>
        <script setup lang="ts">
        import { computed, inject, provide, ref } from 'vue'
        const bCount = ref(10)
        const a = inject<{ count: { value: number } } | null>('ctx-a', null)
        const aVal = computed(() => (a?.count?.value ?? 0) + bCount.value)
        provide('ctx-b', { count: bCount })
        </script>
      `,
      'pages/index/index': `
        <template><view><NodeA /><NodeB /></view></template>
        <script setup lang="ts">
        import NodeA from '../../components/NodeA.vue'
        import NodeB from '../../components/NodeB.vue'
        </script>
      `
    })
    expect(cycleProject.result.errors).toEqual([])
    const shared = new Map<string, { exports: unknown }>()
    const regA = await loadWeChatRegistration(cycleProject.output, 'components/NodeA', 'Component', shared)
    const regB = await loadWeChatRegistration(cycleProject.output, 'components/NodeB', 'Component', shared)
    const instA = createWeChatInstance(regA.options)
    const instB = createWeChatInstance(regB.options)
    runWeChatLifecycle(instA, 'attached')
    runWeChatLifecycle(instB, 'attached')
    linkWeChatRelations(instA, [instB])
    linkWeChatRelations(instB, [instA])
    expect(instA.data.bVal).toBe(11)
    expect(instB.data.aVal).toBe(11)
    instA.export.call(instA).bump()
    expect(instB.data.aVal).toBe(12)
    await flushWeChatWatchers()
    runWeChatLifecycle(instA, 'detached')
    runWeChatLifecycle(instB, 'detached')
  })
})
