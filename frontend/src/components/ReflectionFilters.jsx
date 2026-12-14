import PaginatedSongSelect from './PaginatedSongSelect'
import SelectPicker from './SelectPicker'

const SORT_OPTIONS = [
  { label: 'Latest', value: 'latest' },
  { label: 'Oldest', value: 'oldest' },
  { label: 'Most liked', value: 'most_liked' },
  { label: 'Most discussed', value: 'most_discussed' },
]

export default function ReflectionFilters({ query, setQuery, showAdd, songId, setSongId, songs, sort, setSort, onAdd }) {
  return (
    <section className={`rw-filters${showAdd ? '' : ' rw-filters--without-action'}`} aria-label="Reflection filters">
      <label className="rw-search">
        <span>Search reflections</span>
        <input
          autoCapitalize="none"
          autoCorrect="off"
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search memories..."
          spellCheck={false}
          type="search"
          value={query}
        />
      </label>
      <PaginatedSongSelect
        allLabel="All songs"
        id="reflection-filter-song"
        initialSongs={songs}
        label="Song"
        onChange={setSongId}
        showLoadMore={false}
        showSearch={false}
        value={songId}
      />
      <SelectPicker
        id="reflection-filter-sort"
        label="Sort"
        onChange={setSort}
        options={SORT_OPTIONS}
        value={sort}
      />
      {showAdd && <button className="rw-primary-button" onClick={onAdd} type="button">+ Add Reflection</button>}
    </section>
  )
}
