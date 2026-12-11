import './ApplicationBrandReveal.css';
import { useEffect, useState } from 'react';
import logo from '../assets/payverify-logo.png';
import animation from '../assets/payverify-logo-reveal.mp4';

export default function ApplicationBrandReveal() {
    const [showVideo, setShowVideo] = useState(false);
    const [playing, setPlaying] = useState(false);
    useEffect(() => {
        const motion = matchMedia('(prefers-reduced-motion: reduce)');
        if (!motion.matches) setShowVideo(true);
        const stopForReducedMotion = () => {
            if (motion.matches) {
                setShowVideo(false);
                setPlaying(false);
            }
        };
        motion.addEventListener('change', stopForReducedMotion);
        return () => motion.removeEventListener('change', stopForReducedMotion);
    }, []);
    const showLogo = () => {
        setShowVideo(false);
        setPlaying(false);
    };
    return <div className={playing ? 'pv-brand-reveal is-playing' : 'pv-brand-reveal'}>
        <img src={logo} alt="PayVerify" />
        {showVideo && <video src={animation} muted playsInline autoPlay aria-hidden="true"
            onPlaying={() => setPlaying(true)} onEnded={showLogo} onError={showLogo} />}
    </div>;
}
