import { inject } from 'vue';
import { type LocationQuery, type LocationQueryRaw, routeLocationKey } from 'vue-router';

/** A link inside the page: its path and its query. */
export type RepoLink = { path: string; query: LocationQueryRaw };

/**
 * The part of a query that holds the repo filter.
 * @param query the route's query, if there is a route
 * @returns the target's name, or undefined when none is chosen
 */
export function repoIn(query: LocationQuery | undefined): string | undefined {
  return typeof query?.repo === 'string' && query.repo !== '' ? query.repo : undefined;
}

/**
 * Makes links that keep the repo filter of the current URL, so it holds from one view to another.
 * Call it in a component's setup.
 * @returns a function from a path, and the link's own query, to the link: the path alone when there is no query
 */
export function useRepoLink(): (path: string, query?: LocationQueryRaw) => RepoLink | string {
  const route = inject(routeLocationKey, undefined);
  return (path, query = {}) => {
    const repo = repoIn(route?.query);
    const all = { ...query, ...(repo === undefined ? {} : { repo }) };
    return Object.keys(all).length ? { path, query: all } : path;
  };
}
