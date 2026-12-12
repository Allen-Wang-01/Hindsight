import { useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent, type RefObject } from 'react'
import { MAX_FAULTS, parseFaultSpecs } from '../../utils/chatText'
import FaultPanel from './FaultPanel'
import styles from './Chat.module.scss'

const MAX_TEXTAREA_HEIGHT = 200

interface ComposerProps {
    /** Resolves true when the message was accepted; the box is then cleared. */
    onSend: (text: string, faults: string[]) => Promise<boolean>
    /** A reply is streaming: sending is off and Stop is shown. */
    streaming?: boolean
    onStop?: () => void
    placeholder?: string
    autoFocus?: boolean
    /** Lets the page focus the text box. */
    inputRef?: RefObject<HTMLTextAreaElement | null>
    /** Text the box starts with; remount the composer (key) to change it. */
    initialText?: string
}

const Composer = ({
    onSend,
    streaming = false,
    onStop,
    placeholder = 'Message',
    autoFocus,
    inputRef,
    initialText = '',
}: ComposerProps) => {
    const [text, setText] = useState(initialText)
    const [faults, setFaults] = useState('')
    const [sending, setSending] = useState(false)
    const ownRef = useRef<HTMLTextAreaElement>(null)
    const textareaRef = inputRef ?? ownRef

    // Grows with the text up to a cap.
    useLayoutEffect(() => {
        const el = textareaRef.current
        if (!el) return
        el.style.height = 'auto'
        el.style.height = `${Math.min(el.scrollHeight, MAX_TEXTAREA_HEIGHT)}px`
    }, [text, textareaRef])

    const specs = parseFaultSpecs(faults)
    const canSend = text.trim().length > 0 && !sending && !streaming && specs.length <= MAX_FAULTS

    const submit = async () => {
        if (!canSend) return
        setSending(true)
        try {
            if (await onSend(text.trim(), specs)) {
                setText('')
                setFaults('')
            }
        } finally {
            setSending(false)
        }
    }

    const handleSubmit = (e: FormEvent) => {
        e.preventDefault()
        void submit()
    }

    const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
        // Enter sends; Shift+Enter adds a line. Ignored while an IME is composing.
        if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault()
            void submit()
        }
    }

    return (
        <form className={styles.composer} onSubmit={handleSubmit}>
            <FaultPanel value={faults} onChange={setFaults} />
            <div className={styles.composerBox}>
                <textarea
                    ref={textareaRef}
                    className={styles.textarea}
                    rows={1}
                    placeholder={placeholder}
                    value={text}
                    onChange={(e) => setText(e.target.value)}
                    onKeyDown={handleKeyDown}
                    autoFocus={autoFocus}
                />
                {streaming ? (
                    <button type="button" className={styles.stopButton} onClick={onStop}>
                        Stop
                    </button>
                ) : (
                    <button type="submit" className={styles.sendButton} disabled={!canSend}>
                        Send
                    </button>
                )}
            </div>
        </form>
    )
}

export default Composer
