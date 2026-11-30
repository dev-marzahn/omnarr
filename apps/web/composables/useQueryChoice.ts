export function useQueryChoice(param: string, choices: MaybeRefOrGetter<readonly string[]>, fallback: string) {
  const route = useRoute();
  const router = useRouter();
  const first = () => toValue(choices)[0] ?? fallback;
  return computed({
    get: () => {
      const value = route.query[param];
      return typeof value === 'string' && toValue(choices).includes(value) ? value : first();
    },
    set: (value: string) => void router.replace({ query: { ...route.query, [param]: value === first() ? undefined : value } }),
  });
}
