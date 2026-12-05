import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { conversationKeys, getConversationConfig } from '../../api/conversations'
import { MAX_FAULTS, parseFaultSpecs } from '../../utils/chatText'
import styles from './Chat.module.scss'

interface FaultPanelProps {
    value: string
    onChange: (value: string) => void
}

/** Dev-only: fault specs for the next message. Shown only when the server has injection on. */
const FaultPanel = ({ value, onChange }: FaultPanelProps) => {
    const [open, setOpen] = useState(false)
    const { data: config } = useQuery({
        queryKey: conversationKeys.config,
        queryFn: getConversationConfig,
        staleTime: Infinity,
    })
    if (!config?.faultInjectionEnabled) return null

    const count = parseFaultSpecs(value).length
    return (
        <div className={styles.faultPanel}>
            <button type="button" className={styles.faultToggle} onClick={() => setOpen((o) => !o)}>
                Fault injection{count > 0 ? ` · ${count} armed` : ''} {open ? '▾' : '▸'}
            </button>
            {open && (
                <div className={styles.faultBody}>
                    <input
                        className={styles.faultInput}
                        list="fault-specs"
                        placeholder="e.g. tool-error:record_progress, stream-interrupt"
                        value={value}
                        onChange={(e) => onChange(e.target.value)}
                    />
                    <datalist id="fault-specs">
                        <option value="stream-interrupt" />
                        {config.toolNames.flatMap((name) => [
                            <option key={`e-${name}`} value={`tool-error:${name}`} />,
                            <option key={`t-${name}`} value={`tool-timeout:${name}`} />,
                        ])}
                    </datalist>
                    <p className={styles.faultHint}>
                        Up to {MAX_FAULTS}, comma-separated. Sent with your next message, then cleared.
                    </p>
                    {count > MAX_FAULTS && <p className={styles.faultError}>Too many faults.</p>}
                </div>
            )}
        </div>
    )
}

export default FaultPanel
