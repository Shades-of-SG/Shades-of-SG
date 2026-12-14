import { useEffect, useId, useRef, useState } from 'react'
import { Check, ChevronDown } from 'lucide-react'

export default function SelectPicker({
  className = '',
  id,
  label,
  onChange,
  options = [],
  placeholder = 'Select an option',
  value = '',
}) {
  const [open, setOpen] = useState(false)
  const generatedId = useId()
  const controlId = id || generatedId
  const rootRef = useRef(null)
  const triggerRef = useRef(null)
  const optionsRef = useRef(null)

  useEffect(() => {
    if (!open) return undefined

    function handlePointerDown(event) {
      if (rootRef.current && !rootRef.current.contains(event.target)) {
        setOpen(false)
      }
    }

    function handleKeyDown(event) {
      if (event.key === 'Escape') {
        event.preventDefault()
        setOpen(false)
        triggerRef.current?.focus()
      }
    }

    document.addEventListener('pointerdown', handlePointerDown)
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [open])

  const selectedOption = options.find((option) => option.value === value)
  const displayLabel = selectedOption?.label || placeholder

  function focusOption(targetIndex) {
    const optionButtons = [...(optionsRef.current?.querySelectorAll('[role="option"]') || [])]
    if (!optionButtons.length) return
    const clampedIndex = (targetIndex + optionButtons.length) % optionButtons.length
    optionButtons[clampedIndex]?.focus()
  }

  function selectOption(nextValue) {
    setOpen(false)
    triggerRef.current?.focus()
    onChange(nextValue)
  }

  function handleTriggerKeyDown(event) {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    event.preventDefault()
    if (!open) {
      setOpen(true)
    }
    window.requestAnimationFrame(() => {
      const optionButtons = [...(optionsRef.current?.querySelectorAll('[role="option"]') || [])]
      if (!optionButtons.length) return
      const selectedIndex = optionButtons.findIndex((button) => button.getAttribute('aria-selected') === 'true')
      if (selectedIndex >= 0) {
        optionButtons[selectedIndex]?.focus()
      } else {
        focusOption(event.key === 'ArrowUp' ? optionButtons.length - 1 : 0)
      }
    })
  }

  function handleOptionKeyDown(event) {
    const optionButtons = [...(optionsRef.current?.querySelectorAll('[role="option"]') || [])]
    const currentIndex = optionButtons.indexOf(event.currentTarget)
    if (currentIndex === -1) return

    if (event.key === 'ArrowDown') {
      event.preventDefault()
      focusOption(currentIndex + 1)
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      focusOption(currentIndex - 1)
    } else if (event.key === 'Home') {
      event.preventDefault()
      focusOption(0)
    } else if (event.key === 'End') {
      event.preventDefault()
      focusOption(optionButtons.length - 1)
    } else if (event.key === 'Escape') {
      event.preventDefault()
      setOpen(false)
      triggerRef.current?.focus()
    }
  }

  return (
    <div
      className={`select-picker paginated-song-picker${open ? ' is-open' : ''}${className ? ` ${className}` : ''}`}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false)
      }}
      ref={rootRef}
    >
      <span className="paginated-song-picker__label" id={`${controlId}-label`}>{label}</span>
      <button
        aria-controls={`${controlId}-options`}
        aria-expanded={open}
        aria-haspopup="listbox"
        aria-labelledby={`${controlId}-label ${controlId}`}
        className="paginated-song-picker__trigger"
        id={controlId}
        onClick={() => setOpen((current) => !current)}
        onKeyDown={handleTriggerKeyDown}
        ref={triggerRef}
        role="combobox"
        type="button"
      >
        <span>{displayLabel}</span>
        <ChevronDown aria-hidden="true" size={18} />
      </button>
      {open ? (
        <div className="paginated-song-picker__menu">
          <div
            aria-labelledby={`${controlId}-label`}
            className="paginated-song-picker__options"
            id={`${controlId}-options`}
            ref={optionsRef}
            role="listbox"
          >
            {options.map((option) => {
              const isSelected = option.value === value
              return (
                <button
                  aria-selected={isSelected}
                  className={isSelected ? 'is-selected' : ''}
                  key={option.value}
                  onClick={() => selectOption(option.value)}
                  onKeyDown={handleOptionKeyDown}
                  onMouseDown={(event) => event.preventDefault()}
                  role="option"
                  type="button"
                >
                  <span>{option.label}</span>
                  {isSelected ? <Check aria-hidden="true" size={16} /> : null}
                </button>
              )
            })}
          </div>
        </div>
      ) : null}
    </div>
  )
}
