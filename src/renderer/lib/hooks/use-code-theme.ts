import { useAtomValue } from "jotai"
import { useTheme } from "next-themes"
import { vscodeCodeThemeLightAtom, vscodeCodeThemeDarkAtom, fullThemeDataAtom } from "../atoms"

export function useCodeTheme(): string {
  const { resolvedTheme } = useTheme()
  const lightTheme = useAtomValue(vscodeCodeThemeLightAtom)
  const darkTheme = useAtomValue(vscodeCodeThemeDarkAtom)
  const fullTheme = useAtomValue(fullThemeDataAtom)

  if (fullTheme) {
    return fullTheme.id
  }

  return resolvedTheme === "light" ? lightTheme : darkTheme
}
