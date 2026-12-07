import {
  providerSignInBrowserLabels,
  providerSignInBrowsers,
  type ProviderSignInBrowser,
} from "../../../shared/provider-sign-in-browser"

type ProviderSignInBrowserSelectProps = {
  value: ProviderSignInBrowser
  onChange: (browser: ProviderSignInBrowser) => void
  disabled?: boolean
}

export function ProviderSignInBrowserSelect({
  value,
  onChange,
  disabled,
}: ProviderSignInBrowserSelectProps) {
  return (
    <label className="grid gap-1.5 text-sm">
      <span>Sign-in browser</span>
      <select
        className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
        value={value}
        disabled={disabled}
        onChange={(event) => {
          const browser = providerSignInBrowsers.find((option) => option === event.target.value)
          if (browser) onChange(browser)
        }}
      >
        {providerSignInBrowsers.map((browser) => (
          <option key={browser} value={browser}>
            {providerSignInBrowserLabels[browser]}
          </option>
        ))}
      </select>
    </label>
  )
}
